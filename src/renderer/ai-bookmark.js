/* 繁中 PDF 編輯器 #134 AI 智能書籤介面層。
   書籤面板（空狀態＋工具列）與功能區按鈕 → 選深度/附加或取代 →
   AI 產生 → 預覽勾選改名調層級 → 套用（整批一次復原）。
   純邏輯在 src/ai-bookmark-core.js。 */
const B = window.AppBridge;
const Core = window.AiBookmarkCore;
const $ = (s) => document.querySelector(s);
const esc = (s) => B.esc(s);

let busy = false;
let stopFlag = false;

function enginePrivacyNote(cfg) {
  const url = cfg.engine === 'api' ? cfg.apiBaseUrl
    : cfg.engine === 'llama' ? cfg.llamaUrl : cfg.ollamaUrl;
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) { /* 設定已驗證 */ }
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (loopback)
    return '目前模型端點在這台電腦（' + host + '），文件文字不會送出這台電腦。';
  return '隱私提示：目前模型端點在遠端主機（' + (host || '未填') +
    '），文件文字（候選標題或分段內容）會送到該主機產生書籤。';
}

async function collectInput(onStatus) {
  /* 先取全文（含掃描頁自動 OCR），OCR 文字也要進候選預篩，
     否則掃描章節在候選模式被漏掉 */
  const info = await window.V10UI.pagesTextInfo(0, B.pages.length - 1, onStatus);
  const ocrByPage = {};
  for (const p of info.pageTexts) ocrByPage[p.page] = p.text;
  const pagesLines = [];
  for (let i = 0; i < B.pages.length; i++) {
    const lines = await B.getTextLines(B.pages[i]).catch(() => []);
    const mapped = lines.map(l => ({ text: l.text, h: l.h }));
    if (!mapped.some(l => l.text.trim().length >= 20) && ocrByPage[i]) {
      for (const t of ocrByPage[i].split('\n'))
        if (t.trim()) mapped.push({ text: t.trim(), h: 0 });
    }
    pagesLines.push({ page: i, lines: mapped });
  }
  const candidates = Core.extractCandidates(pagesLines);
  return { candidates, info };
}

function previewHTML(items, mode, info) {
  const rows = items.map((b, i) => {
    const opts = [0, 1, 2, 3].map(d =>
      '<option value="' + d + '"' + (d === b.depth ? ' selected' : '') +
      '>第 ' + (d + 1) + ' 層</option>').join('');
    /* #159：名稱欄彈性伸縮吃滿剩餘寬度（長標題完整可編輯），
       頁碼/階層固定不重疊；版面規則在 styles.css .ai-bm-row */
    return '<div class="row ai-bm-row" data-i="' + i +
      '" style="margin-left:' + (b.depth * 18) + 'px">' +
      '<input type="checkbox" class="aibm-pick" data-i="' + i + '"' +
      (b.verified ? ' checked' : '') + ' aria-label="套用此書籤">' +
      '<label class="aibm-title-wrap">書籤名稱 ' +
      '<input type="text" class="aibm-title" data-i="' + i +
      '" value="' + B.escapeAttr(b.title) +
      '" title="' + B.escapeAttr(b.title) + '"></label>' +
      '<label>第 <input type="number" class="aibm-page" data-i="' + i +
      '" value="' + (b.page + 1) + '" min="1" max="' + B.pages.length +
      '"> 頁</label>' +
      '<label>階層 <select class="aibm-depth" data-i="' + i + '">' + opts +
      '</select></label>' +
      (b.verified ? '' :
        '<span class="hint" title="標題在該頁文字中核對不到，預設不勾選">⚠ 未核對</span>') +
      '</div>';
  }).join('');
  const notes = [];
  if (info) {
    const unread = Math.max(0, (info.scannedPages || 0) - (info.ocrPages || 0));
    if (unread > 0)
      notes.push('有 ' + unread + ' 頁掃描件未讀到文字（' +
        (info.skipped > 0 ? '其中 ' + info.skipped + ' 頁超過自動辨識上限，' : '') +
        '其餘辨識未取得文字），書籤可能不完整；可先做 OCR 再產生。');
    if (info.ocrPages > 0)
      notes.push('其中 ' + info.ocrPages + ' 頁為掃描件，已自動辨識文字帶入。');
    if (info.truncated > 0)
      notes.push('AI 產生的書籤超過上限，已截斷最後 ' + info.truncated + ' 項。');
  }
  const unverified = items.filter(b => !b.verified).length;
  if (unverified)
    notes.push(unverified + ' 項標題在該頁核對不到，已預設不勾選，請自行確認。');
  return '<div class="aibm-preview">' +
    '<p class="hint">AI 產生 ' + items.length + ' 個書籤，勾選要套用的，' +
    '可改名、改頁碼、調階層。套用方式：' +
    (mode === 'replace' ? '取代全部現有書籤' : '附加到現有書籤') +
    '，套用後可按復原整批退回。視窗右邊/下邊/右下角可拖曳縮放。</p>' +
    (notes.length ? '<p class="hint">' + notes.map(esc).join('<br>') + '</p>' : '') +
    '<div class="aibm-list">' + rows + '</div></div>';
}

async function openAiBookmarks() {
  if (busy) { B.status('AI 智能書籤正在產生中'); return; }
  if (!B.needDoc()) return;
  const cfg = window.V10UI.llmConfig();
  const invalid = window.LlmCore.validateConfig(cfg);
  if (invalid) {
    await B.showModal('AI 智能書籤', '<p>' + esc(invalid) + '</p>');
    return;
  }
  const existing = (B.extras.bookmarks || []).length;
  const okOpt = await B.showModal('AI 智能書籤',
    '<div class="row"><label>深度</label><select id="aibm-depth-mode">' +
    '<option value="outline">大綱</option>' +
    '<option value="outline1" selected>大綱+1子層（建議）</option>' +
    '<option value="outline2">大綱+2子層</option>' +
    '<option value="outline3">大綱+3子層</option></select></div>' +
    '<div class="row"><label>套用方式</label><select id="aibm-mode">' +
    '<option value="append" selected>附加到現有書籤（建議）</option>' +
    '<option value="replace">取代全部現有書籤</option></select></div>' +
    '<p class="hint">AI 會讀整份文件判斷章節，先給你預覽勾選修改，確認後才套用。' +
    '目前已有 ' + existing + ' 個書籤。掃描檔沒有文字時會先自動辨識（有頁數上限，未讀頁會明講）。</p>' +
    '<p class="hint">' + esc(enginePrivacyNote(cfg)) + '</p>', '開始產生');
  if (!okOpt) return;
  const depthMode = $('#aibm-depth-mode').value;
  const mode = $('#aibm-mode').value;

  busy = true; stopFlag = false;
  B.showProgress('AI 智能書籤產生中');
  B.setProgress(0.05, '讀取文件文字中…');
  try {
    const { candidates, info } = await collectInput(
      (m) => B.setProgress(0.1, m));
    if (stopFlag) { B.status('已停止產生 AI 智能書籤，未套用'); return; }
    if (!info.pageTexts.length && candidates.length < 3) {
      B.hideProgress();
      await B.showModal('AI 智能書籤',
        '<p>這份文件沒有可讀的文字（可能是掃描檔），AI 無法判斷章節。' +
        '請先做 OCR 文字辨識，再回來產生書籤。</p>');
      return;
    }
    const result = await Core.generateBookmarks({
      chatFn: (messages) => window.V10UI.chatFn(cfg, messages, {}),
      candidates, pageTexts: info.pageTexts, depthMode,
      pageCount: B.pages.length, docName: B.activeDocName,
      maxChars: cfg.chunkChars,
      shouldStop: () => stopFlag,
      onProgress: (i, parts) => B.setProgress(
        0.15 + 0.8 * (i / Math.max(1, parts)),
        'AI 判斷章節中（第 ' + (i + 1) + '/' + parts + ' 段，按取消可停止）…')
    });
    B.hideProgress();
    if (result.stopped) { B.status('已停止產生 AI 智能書籤，未套用'); return; }
    info.truncated = result.truncated || 0;
    let items = Core.verifyTitles(result.bookmarks, info.pageTexts);
    if (!items.length) { B.status('AI 沒有產生任何書籤'); return; }

    /* 預覽迴圈：內容有誤可修正再確認，不遺失預覽 */
    for (;;) {
      /* #159：預覽視窗寬版＋可拖曳縮放並記住大小 */
      const ok = await B.showModal('AI 智能書籤預覽',
        previewHTML(items, mode, info), '套用勾選的書籤',
        { wide: true, resizable: { storageKey: 'aiBookmarkPreviewSize',
          minW: 640, minH: 420, defaultW: 960, defaultH: 640 } });
      if (!ok) { B.status('已取消，未套用 AI 書籤'); return; }
      const picks = [...document.querySelectorAll('.aibm-pick')]
        .filter(c => c.checked).map(c => {
          const i = Number(c.dataset.i);
          return {
            title: document.querySelector('.aibm-title[data-i="' + i + '"]').value,
            page: Number(document.querySelector('.aibm-page[data-i="' + i + '"]').value),
            depth: Number(document.querySelector('.aibm-depth[data-i="' + i + '"]').value)
          };
        });
      if (!picks.length) { B.status('沒有勾選任何書籤，未套用'); return; }
      const v = Core.validateBookmarks(picks,
        { pageCount: B.pages.length, maxDepth: Core.maxDepthOf(depthMode) });
      if (!v.ok) {
        items = items.map((b, i) => {
          const t = document.querySelector('.aibm-title[data-i="' + i + '"]');
          const p = document.querySelector('.aibm-page[data-i="' + i + '"]');
          const d = document.querySelector('.aibm-depth[data-i="' + i + '"]');
          return { ...b, title: t ? t.value : b.title,
            page: p ? Number(p.value) - 1 : b.page,
            depth: d ? Number(d.value) : b.depth,
            verified: document.querySelector('.aibm-pick[data-i="' + i + '"]').checked };
        });
        await B.showModal('預覽內容有誤',
          '<p>' + esc(v.errors.join('；')) + '</p><p class="hint">請修正後再套用。</p>');
        continue;
      }
      if (mode === 'replace' && existing > 0) {
        const okReplace = await B.showModal('取代全部書籤',
          '<p>確定要用 AI 書籤取代現有 ' + existing + ' 個書籤嗎？' +
          '套用後可按復原整批退回。</p>', '確定取代');
        if (!okReplace) { B.status('已取消取代，未套用'); return; }
      }
      const merged = Core.mergeWithExisting(
        B.extras.bookmarks || [], v.bookmarks, mode);
      B.pushHistory(); // 整批一次復原
      B.setExtrasBookmarks(merged.bookmarks);
      B.markDirty();
      B.renderOutline();
      B.showSide('outline');
      B.status('AI 智能書籤已套用 ' + merged.added + ' 個' +
        (merged.skipped ? '（' + merged.skipped + ' 個與現有重複已略過）' : '') +
        '，另存時寫入 PDF 大綱');
      return;
    }
  } catch (e) {
    B.hideProgress();
    await B.showModal('AI 智能書籤失敗',
      '<p>' + esc((e && e.message) || String(e)) + '</p>');
  } finally {
    busy = false;
    B.hideProgress();
  }
}

/* 停止：進度框取消鈕（段與段之間檢查；有後端取消介面時一併呼叫） */
const cancelBtn = document.querySelector('#progress-cancel');
if (cancelBtn) cancelBtn.addEventListener('click', () => {
  if (!busy) return;
  stopFlag = true;
  if (window.api && window.api.llmChatCancel) {
    try { window.api.llmChatCancel(); } catch (e) { /* 無取消介面時段間停止 */ }
  }
  B.status('停止中…（目前這段跑完即停，不會套用）');
});

/* 書籤面板按鈕：空狀態與工具列都要有（renderOutline 會重建內容，用觀察器補上） */
function injectPanelButton() {
  const box = document.querySelector('#side-outline');
  if (!box || box.querySelector('.aibm-btn')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'aibm-btn';
  btn.textContent = '✨ AI 智能書籤';
  btn.title = '讓 AI 讀整份文件自動製作書籤（先預覽再套用）';
  btn.addEventListener('click', openAiBookmarks);
  const bar = box.querySelector('.bm-toolbar');
  if (bar) bar.appendChild(btn);
  else {
    const wrap = document.createElement('div');
    wrap.className = 'bm-toolbar';
    wrap.appendChild(btn);
    box.prepend(wrap);
  }
}
const outlineBox = document.querySelector('#side-outline');
if (outlineBox) {
  new MutationObserver(injectPanelButton)
    .observe(outlineBox, { childList: true });
  injectPanelButton();
}

Object.assign(B.actions, { aiSmartBookmarks: openAiBookmarks });
window.AiBookmarkUI = { openAiBookmarks,
  get busy() { return busy; } };
