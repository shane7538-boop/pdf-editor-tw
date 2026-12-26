/* 繁中 PDF 編輯器 v6 介面層：書籤批次工具、頁面進階操作、專用窗格
   （簽章/目的地/內容/圖章調色盤/樣式調色盤/歷史/連結）、工作階段與文件復原。
   純邏輯在 src/v6-core.js；文件狀態經 AppBridge 存取。 */
const B = window.AppBridge;
const V6 = window.V6Core;
const $ = (s) => document.querySelector(s);
const esc = (s) => B.esc(s);

function bms() { return B.extras.bookmarks || []; }
function setBms(list, msg) {
  B.pushHistory();
  B.setExtrasBookmarks(list);
  B.renderOutline();
  if (msg) B.status(msg + '（另存時寫入 PDF 大綱）');
}
function needBms() {
  if (!B.needDoc()) return false;
  if (!bms().length) { B.status('這份文件還沒有書籤，先新增或用「由標題產生」'); return false; }
  return true;
}
function replacePages(newPages) {
  B.pages.splice(0, B.pages.length, ...newPages);
}
function clonePage(pg) {
  const copy = JSON.parse(JSON.stringify(pg));
  copy.id = B.newId();
  (copy.anns || []).forEach(a => { a.id = B.newId(); });
  return copy;
}
function rangeOf(text) {
  return window.Core2.parsePageRange(text, B.pages.length);
}

/* ---------- 書籤批次工具 ---------- */
async function bmFromHeadings() {
  if (!B.needDoc()) return;
  const ok = await B.showModal('由標題產生書籤',
    '<div class="row"><label>最小標題字級</label><select id="v6-bmh-size">' +
    '<option value="12">12pt 以上</option><option value="14" selected>14pt 以上</option>' +
    '<option value="16">16pt 以上</option><option value="18">18pt 以上</option></select></div>' +
    '<div class="row"><label>處理方式</label><select id="v6-bmh-mode">' +
    '<option value="replace">取代現有書籤</option><option value="append">附加到現有書籤</option></select></div>' +
    '<p class="hint">掃描每頁大字行當章節標題（字級越大層級越高）。產生後可用批次工具再整理。</p>');
  if (!ok) return;
  const minSize = parseInt($('#v6-bmh-size').value, 10);
  const mode = $('#v6-bmh-mode').value;
  B.status('掃描標題中…');
  const lines = [];
  for (let i = 0; i < B.pages.length; i++) {
    const { items } = await B.pageText(B.pages[i]);
    // 同一列（y 接近）的文字片段併成一行
    const rows = new Map();
    items.forEach(it => {
      const size = Math.abs(it.transform[3]) || it.height || 0;
      if (size < minSize) return;
      const key = Math.round(it.transform[5] / 4);
      if (!rows.has(key)) rows.set(key, { page: i, text: '', size, y: it.transform[5] });
      const r = rows.get(key);
      r.text += it.str;
      r.size = Math.max(r.size, size);
    });
    [...rows.values()].sort((a, b) => b.y - a.y).forEach(r => lines.push(r));
  }
  const found = V6.bmFromHeadingLines(lines, { minSize });
  if (!found.length) { B.status('沒有找到符合字級的標題行，可降低最小字級再試'); return; }
  const list = mode === 'append' ? bms().concat(found) : found;
  setBms(V6.bmSort(list, 'page'), '已由標題產生 ' + found.length + ' 個書籤');
  B.showSide('outline');
}

const v6actions = {
  v6BmFromHeadings: bmFromHeadings,
  v6BmEveryN: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('每 N 頁建立書籤',
      '<div class="row"><label>間隔頁數</label><input id="v6-bmn-n" type="number" value="10" min="1"></div>' +
      '<div class="row"><label>標題樣板</label><input id="v6-bmn-t" type="text" value="第 {page} 頁"></div>' +
      '<div class="row"><label>處理方式</label><select id="v6-bmn-mode"><option value="append">附加</option><option value="replace">取代現有</option></select></div>');
    if (!ok) return;
    const found = V6.bmEveryNPages(B.pages.length, parseInt($('#v6-bmn-n').value, 10) || 10, $('#v6-bmn-t').value);
    const list = $('#v6-bmn-mode').value === 'append' ? bms().concat(found) : found;
    setBms(V6.bmSort(list, 'page'), '已建立 ' + found.length + ' 個書籤');
    B.showSide('outline');
  },
  v6BmFindReplace: async () => {
    if (!needBms()) return;
    const ok = await B.showModal('書籤標題尋找取代',
      '<div class="row"><label>尋找</label><input id="v6-bmfr-find" type="text"></div>' +
      '<div class="row"><label>取代成</label><input id="v6-bmfr-rep" type="text"></div>' +
      '<div class="row"><label><input id="v6-bmfr-re" type="checkbox"> 使用正則表達式</label></div>');
    if (!ok) return;
    try {
      const r = V6.bmFindReplace(bms(), $('#v6-bmfr-find').value, $('#v6-bmfr-rep').value, $('#v6-bmfr-re').checked);
      setBms(r.bookmarks, '書籤標題已取代 ' + r.count + ' 處');
    } catch (e) { B.status('正則表達式錯誤：' + e.message); }
  },
  v6BmPrefixSuffix: async () => {
    if (!needBms()) return;
    const ok = await B.showModal('書籤標題加前綴/後綴',
      '<div class="row"><label>前綴</label><input id="v6-bmps-pre" type="text" placeholder="如 Skydio "></div>' +
      '<div class="row"><label>後綴</label><input id="v6-bmps-suf" type="text" placeholder="如 （修訂版）"></div>');
    if (!ok) return;
    setBms(V6.bmAddPrefixSuffix(bms(), $('#v6-bmps-pre').value, $('#v6-bmps-suf').value),
      '已為 ' + bms().length + ' 個書籤加前後綴');
  },
  v6BmCase: async () => {
    if (!needBms()) return;
    const ok = await B.showModal('書籤標題大小寫',
      '<div class="row"><label>轉換</label><select id="v6-bmcase-mode">' +
      '<option value="upper">全部大寫 UPPER</option><option value="lower">全部小寫 lower</option>' +
      '<option value="title">每個字首大寫 Title Case</option><option value="sentence">句首大寫 Sentence case</option></select></div>');
    if (!ok) return;
    setBms(V6.bmChangeCase(bms(), $('#v6-bmcase-mode').value), '書籤標題大小寫已轉換');
  },
  v6BmPageNums: async () => {
    if (!needBms()) return;
    const ok = await B.showModal('書籤標題頁碼',
      '<div class="row"><label>樣式</label><select id="v6-bmpn-style">' +
      '<option value="suffix">標題後加（第 N 頁）</option><option value="prefix">標題前加 N.</option>' +
      '<option value="remove">移除標題中的頁碼</option></select></div>');
    if (!ok) return;
    setBms(V6.bmAddPageNumbers(bms(), $('#v6-bmpn-style').value), '書籤標題頁碼已更新');
  },
  v6BmSort: async () => {
    if (!needBms()) return;
    const ok = await B.showModal('書籤排序',
      '<div class="row"><label>依</label><select id="v6-bmsort-by">' +
      '<option value="page">頁碼（同頁保持原順序）</option><option value="title">標題筆劃/字母</option></select></div>');
    if (!ok) return;
    setBms(V6.bmSort(bms(), $('#v6-bmsort-by').value), '書籤已排序');
  },
  v6BmExpand: async () => {
    if (!needBms()) return;
    const anyCollapsed = bms().some(b => b.collapsed);
    bms().forEach(b => { b.collapsed = !anyCollapsed; });
    B.renderOutline();
    B.status(anyCollapsed ? '書籤已全部展開' : '書籤已全部收合（點 ▶ 展開子層）');
  },
  v6BmZoomAction: async () => {
    if (!needBms()) return;
    const sel = bms()[B.selectedBookmark];
    const ok = await B.showModal('書籤目的地縮放/動作',
      '<div class="row"><label>套用範圍</label><select id="v6-bmza-scope">' +
      '<option value="all">全部書籤</option>' +
      (sel ? '<option value="one">只套用選取的「' + esc(sel.title) + '」</option>' : '') + '</select></div>' +
      '<div class="row"><label>目的地縮放</label><select id="v6-bmza-zoom">' +
      '<option value="">不指定（沿用閱讀器）</option><option value="1">100%</option>' +
      '<option value="1.25">125%</option><option value="1.5">150%</option><option value="2">200%</option></select></div>' +
      '<div class="row"><label>開啟網址動作</label><input id="v6-bmza-url" type="text" placeholder="留空=跳頁；填 https://… 則點書籤開網址"></div>' +
      '<p class="hint">縮放與網址動作另存時寫入 PDF 大綱。</p>');
    if (!ok) return;
    const zoom = $('#v6-bmza-zoom').value;
    const url = $('#v6-bmza-url').value.trim();
    const scope = $('#v6-bmza-scope').value;
    let list = bms().map(b => Object.assign({}, b));
    const apply = (b) => {
      if (zoom) b.zoom = parseFloat(zoom); else delete b.zoom;
      if (url) b.actionUrl = /^https?:\/\//i.test(url) ? url : 'https://' + url;
      else delete b.actionUrl;
    };
    if (scope === 'one' && sel) apply(list[B.selectedBookmark]);
    else list.forEach(apply);
    setBms(list, '書籤目的地已更新');
  },
  v6BmExport: async () => {
    if (!needBms()) return;
    const ok = await B.showModal('匯出書籤',
      '<div class="row"><label>格式</label><select id="v6-bmexp-fmt">' +
      '<option value="txt">文字（Tab 層級，可再匯入）</option><option value="html">HTML 清單</option></select></div>');
    if (!ok) return;
    const fmt = $('#v6-bmexp-fmt').value;
    const name = (B.docs[B.activeDoc] ? B.docs[B.activeDoc].name.replace(/\.pdf$/i, '') : '文件') + '-書籤.' + fmt;
    const content = fmt === 'html'
      ? V6.bmExportHtml(bms(), B.docs[B.activeDoc] && B.docs[B.activeDoc].name)
      : V6.bmExportText(bms());
    const saved = await window.api.saveFile(new TextEncoder().encode(content), name);
    B.status(saved ? '書籤已匯出：' + saved : '已取消');
  },
  v6BmImport: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('匯入書籤',
      '<p class="hint">每行一個書籤：標題 後加 Tab 或空白和頁碼；行首 Tab 表示層級。例如：</p>' +
      '<p class="hint">第一章　1<br>　　1.1 概述　3</p>' +
      '<textarea id="v6-bmimp-text" rows="9" placeholder="貼上書籤清單，或按取消後用檔案匯入"></textarea>' +
      '<div class="row"><label>處理方式</label><select id="v6-bmimp-mode">' +
      '<option value="replace">取代現有書籤</option><option value="append">附加</option></select></div>',
      '匯入貼上內容');
    let text = ok ? $('#v6-bmimp-text').value : '';
    if (!text.trim()) {
      const files = await window.api.openFiles({ title: '選擇書籤文字檔',
        filters: [{ name: '文字檔', extensions: ['txt', 'md'] }] });
      if (!files.length) return;
      text = new TextDecoder().decode(files[0].bytes);
    }
    const found = V6.bmParseImport(text);
    if (!found.length) { B.status('沒有解析到書籤'); return; }
    const mode = ok ? $('#v6-bmimp-mode').value : 'replace';
    const list = mode === 'append' ? bms().concat(found) : found;
    setBms(V6.bmSort(list, 'page'), '已匯入 ' + found.length + ' 個書籤');
    B.showSide('outline');
  },
  v6BmValidate: async () => {
    if (!needBms()) return;
    const issues = V6.bmValidate(bms(), B.pages.length);
    await B.showModal('驗證書籤',
      issues.length
        ? '<p>發現 ' + issues.length + ' 個問題：</p><p class="hint">' +
          issues.slice(0, 40).map(i => esc(i.message)).join('<br>') + '</p>'
        : '<p>✓ ' + bms().length + ' 個書籤全部正常：標題、頁碼、層級、重複都沒問題。</p>');
  },
  v6BmCleanup: async () => {
    if (!needBms()) return;
    const maxDepth = Math.max(...bms().map(b => b.depth || 0));
    const ok = await B.showModal('清理書籤',
      '<div class="row"><label>動作</label><select id="v6-bmclean-act">' +
      '<option value="dedupe">移除重複書籤</option>' +
      '<option value="level">刪除某一層（子層上提）</option>' +
      '<option value="all">刪除全部書籤</option></select></div>' +
      '<div class="row"><label>刪除層級</label><select id="v6-bmclean-depth">' +
      Array.from({ length: maxDepth + 1 }, (_, d) =>
        '<option value="' + d + '">第 ' + (d + 1) + ' 層</option>').join('') + '</select></div>');
    if (!ok) return;
    const act = $('#v6-bmclean-act').value;
    if (act === 'dedupe') {
      const r = V6.bmDedupe(bms());
      setBms(r.bookmarks, '已移除 ' + r.removed + ' 個重複書籤');
    } else if (act === 'level') {
      const r = V6.bmDeleteLevel(bms(), parseInt($('#v6-bmclean-depth').value, 10));
      setBms(r.bookmarks, '已刪除該層 ' + r.removed + ' 個書籤，子層上提');
    } else {
      setBms([], '書籤已全部刪除');
    }
  },

  /* ---------- 頁面進階操作 ---------- */
  v6DupPage: () => {
    if (!B.needDoc()) return;
    B.pushHistory();
    replacePages(V6.pageDuplicate(B.pages, B.current, clonePage));
    B.setCurrent(B.current + 1);
    B.refreshAll(); B.buildAnnotList();
    B.status('已複製目前頁，共 ' + B.pages.length + ' 頁');
  },
  v6ReversePages: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('反轉頁序',
      '<p>把全部 ' + B.pages.length + ' 頁順序反過來（最後一頁變第一頁）。書籤頁碼會同步對應。</p>');
    if (!ok) return;
    B.pushHistory();
    const n = B.pages.length;
    replacePages(V6.pageReverse(B.pages));
    if (bms().length) B.setExtrasBookmarks(bms().map(b => Object.assign({}, b, { page: n - 1 - b.page })));
    B.setCurrent(n - 1 - B.current);
    B.refreshAll(); B.renderOutline();
    B.status('頁序已反轉');
  },
  v6SwapPages: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('交換頁面',
      '<div class="row"><label>頁面 A</label><input id="v6-swap-a" type="number" value="' + (B.current + 1) + '" min="1" max="' + B.pages.length + '"></div>' +
      '<div class="row"><label>頁面 B</label><input id="v6-swap-b" type="number" value="' + Math.min(B.pages.length, B.current + 2) + '" min="1" max="' + B.pages.length + '"></div>');
    if (!ok) return;
    const a = parseInt($('#v6-swap-a').value, 10) - 1;
    const b = parseInt($('#v6-swap-b').value, 10) - 1;
    if (!(a >= 0 && a < B.pages.length && b >= 0 && b < B.pages.length) || a === b) {
      B.status('頁碼不正確，未交換'); return;
    }
    B.pushHistory();
    replacePages(V6.pageSwap(B.pages, a, b));
    B.setCurrent(b);
    B.refreshAll();
    B.status('已交換第 ' + (a + 1) + ' 頁與第 ' + (b + 1) + ' 頁');
  },
  v6Normalize: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('正規化頁面尺寸',
      '<div class="row"><label>目標尺寸</label><select id="v6-norm-size">' +
      Object.entries(V6.PAGE_SIZES).map(([k, v]) =>
        '<option value="' + k + '"' + (k === 'a4' ? ' selected' : '') + '>' + v.label + '（' + v.w + '×' + v.h + ' pt）</option>').join('') +
      '</select></div>' +
      '<div class="row"><label>套用範圍</label><input id="v6-norm-range" type="text" value="1-' + B.pages.length + '"></div>' +
      '<p class="hint">內容等比縮放並置中到目標尺寸，另存時生效；橫式頁面自動用橫式尺寸。</p>');
    if (!ok) return;
    const size = V6.PAGE_SIZES[$('#v6-norm-size').value];
    const idx = rangeOf($('#v6-norm-range').value);
    if (!idx.length) { B.status('範圍沒有頁面'); return; }
    B.pushHistory();
    idx.forEach(i => {
      const vs = B.pageViewSize(B.pages[i]);
      const landscape = vs.w > vs.h;
      B.pages[i].targetSize = landscape ? { w: size.h, h: size.w } : { w: size.w, h: size.h };
    });
    B.status('已設定 ' + idx.length + ' 頁正規化為 ' + size.label + '，另存時生效');
  },
  v6Rasterize: () => rasterizeFlow(false),
  v6Enhance: () => rasterizeFlow(true),
  v6Margins: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('設定頁面邊距（裁切）',
      '<div class="row"><label>左邊距 mm</label><input id="v6-mg-l" type="number" value="10" min="0"></div>' +
      '<div class="row"><label>右邊距 mm</label><input id="v6-mg-r" type="number" value="10" min="0"></div>' +
      '<div class="row"><label>上邊距 mm</label><input id="v6-mg-t" type="number" value="10" min="0"></div>' +
      '<div class="row"><label>下邊距 mm</label><input id="v6-mg-b" type="number" value="10" min="0"></div>' +
      '<div class="row"><label>套用範圍</label><input id="v6-mg-range" type="text" value="1-' + B.pages.length + '"></div>' +
      '<p class="hint">以 CropBox 裁掉邊距外的內容，另存時生效；填 0 表示該邊不裁。</p>');
    if (!ok) return;
    const mm = (id) => Math.max(0, parseFloat($(id).value) || 0) * 72 / 25.4;
    const margins = { left: mm('#v6-mg-l'), right: mm('#v6-mg-r'), top: mm('#v6-mg-t'), bottom: mm('#v6-mg-b') };
    const idx = rangeOf($('#v6-mg-range').value);
    B.pushHistory();
    idx.forEach(i => { B.pages[i].margins = Object.assign({}, margins); delete B.pages[i].crop; });
    B.status('邊距已套用到 ' + idx.length + ' 頁，另存時生效');
  },
  v6FindDup: async () => {
    if (!B.needDoc()) return;
    B.status('比對頁面內容中…');
    const fps = [];
    for (let i = 0; i < B.pages.length; i++) {
      const pg = B.pages[i];
      const vs = B.pageViewSize(pg);
      let hash;
      if (pg.imageDataUrl) hash = V6.hashText(pg.imageDataUrl.slice(0, 200000));
      else if (pg.blank) hash = V6.hashText('blank' + JSON.stringify(pg.anns || []));
      else {
        const { text } = await B.pageText(pg);
        hash = V6.hashText(text.replace(/\s+/g, ' '));
      }
      fps.push({ hash, w: vs.baseW, h: vs.baseH });
    }
    const groups = V6.findDuplicatePages(fps);
    if (!groups.length) {
      await B.showModal('找重複頁', '<p>✓ 沒有找到內容相同的重複頁（依文字內容與頁面尺寸比對）。</p>');
      return;
    }
    const ok = await B.showModal('找重複頁',
      '<p>找到 ' + groups.length + ' 組重複頁：</p><p class="hint">' +
      groups.map(g => '第 ' + g.pages.map(p => p + 1).join('、') + ' 頁內容相同').join('<br>') + '</p>' +
      '<div class="row"><label><input id="v6-dup-del" type="checkbox"> 刪除重複頁（每組保留第一頁）</label></div>',
      '確定');
    if (ok && $('#v6-dup-del').checked) {
      const remove = new Set();
      groups.forEach(g => g.pages.slice(1).forEach(p => remove.add(p)));
      B.pushHistory();
      replacePages(B.pages.filter((_, i) => !remove.has(i)));
      B.setCurrent(Math.min(B.current, B.pages.length - 1));
      B.refreshAll();
      B.status('已刪除 ' + remove.size + ' 頁重複頁，剩 ' + B.pages.length + ' 頁');
    }
  },
  v6AnnotSummary: async () => {
    if (!B.needDoc()) return;
    const ok = await B.showModal('註解摘要文件',
      '<div class="row"><label>格式</label><select id="v6-as-fmt">' +
      '<option value="txt">文字摘要</option><option value="html">HTML 表格</option></select></div>' +
      '<p class="hint">依頁彙整全部註解（類型/作者/狀態/內容）。</p>');
    if (!ok) return;
    const labels = {};
    document.querySelectorAll('#annot-list .annot-item').forEach(() => {});
    const summary = V6.annotSummary(B.pages, labels, B.docs[B.activeDoc] && B.docs[B.activeDoc].name);
    const fmt = $('#v6-as-fmt').value;
    const saved = await window.api.saveFile(
      new TextEncoder().encode(fmt === 'html' ? summary.html : summary.text),
      '註解摘要.' + fmt);
    B.status(saved ? '註解摘要已產生（' + summary.rows.length + ' 則）：' + saved : '已取消');
  },

  /* ---------- 工作階段 ---------- */
  v6SessionSave: async () => {
    B.saveDocState();
    const docs = collectSessionDocs();
    if (!docs.length) { B.status('目前沒有已開啟且有檔案路徑的文件可保存工作階段'); return; }
    const ok = await B.showModal('儲存工作階段',
      '<div class="row"><label>名稱</label><input id="v6-sess-name" type="text" value="工作階段 ' +
      new Date().toLocaleString('zh-TW') + '"></div>' +
      '<p class="hint">保存 ' + docs.length + ' 份文件、目前頁面與縮放，之後可一鍵還原。</p>');
    if (!ok) return;
    const sessions = await loadSessions();
    sessions.push(V6.sessionSerialize($('#v6-sess-name').value, docs, B.activeDoc));
    await saveSessions(sessions);
    B.status('工作階段已儲存（' + docs.length + ' 份文件）');
  },
  v6SessionRestore: async () => {
    const sessions = await loadSessions();
    if (!sessions.length) { B.status('還沒有儲存的工作階段，先用「儲存工作階段」'); return; }
    const ok = await B.showModal('還原工作階段',
      '<div class="row"><label>選擇</label><select id="v6-sess-pick">' +
      sessions.map((s, i) => '<option value="' + i + '">' + esc(s.name) + '（' + s.docs.length + ' 份文件）</option>').join('') +
      '</select></div>');
    if (!ok) return;
    await restoreSession(sessions[parseInt($('#v6-sess-pick').value, 10)]);
  },
  v6SessionManage: async () => {
    const sessions = await loadSessions();
    if (!sessions.length) { B.status('還沒有儲存的工作階段'); return; }
    const ok = await B.showModal('管理工作階段',
      '<div class="row"><label>選擇</label><select id="v6-sessm-pick">' +
      sessions.map((s, i) => '<option value="' + i + '">' + esc(s.name) + '（' + esc(String(s.savedAt).slice(0, 16).replace('T', ' ')) + '）</option>').join('') +
      '</select></div><p class="hint">按「刪除」移除選取的工作階段。</p>', '刪除');
    if (!ok) return;
    sessions.splice(parseInt($('#v6-sessm-pick').value, 10), 1);
    await saveSessions(sessions);
    B.status('工作階段已刪除，剩 ' + sessions.length + ' 個');
  }
};

async function rasterizeFlow(enhance) {
  if (!B.needDoc()) return;
  const ok = await B.showModal(enhance ? '掃描增強（光柵化）' : '光柵化頁面',
    '<div class="row"><label>解析度 dpi</label><select id="v6-rz-dpi">' +
    '<option value="150">150</option><option value="200" selected>200</option><option value="300">300</option></select></div>' +
    '<div class="row"><label>套用範圍</label><input id="v6-rz-range" type="text" value="' + (B.current + 1) + '"></div>' +
    '<p class="hint">' + (enhance
      ? '把頁面轉成圖片並做對比/銳利增強（適合掃描件）；文字將不可搜尋，可再 OCR。'
      : '把頁面轉成圖片頁；文字將不可搜尋，可再 OCR。註解保留在圖片上方。') + '</p>');
  if (!ok) return;
  const dpi = parseInt($('#v6-rz-dpi').value, 10);
  const idx = rangeOf($('#v6-rz-range').value);
  if (!idx.length) { B.status('範圍沒有頁面'); return; }
  B.pushHistory();
  B.status((enhance ? '掃描增強' : '光柵化') + '中…');
  for (const i of idx) {
    const pg = B.pages[i];
    const { canvas, vs } = await B.renderPageToCanvas(pg, dpi / 72);
    let out = canvas;
    if (enhance) {
      out = document.createElement('canvas');
      out.width = canvas.width; out.height = canvas.height;
      const ctx = out.getContext('2d');
      ctx.filter = 'contrast(1.35) brightness(1.05) grayscale(0.15)';
      ctx.drawImage(canvas, 0, 0);
    }
    B.pages[i] = { id: pg.id, src: -1, srcIndex: -1, blank: false,
      imageDataUrl: out.toDataURL('image/jpeg', 0.88), w: vs.baseW, h: vs.baseH, rot: 0, anns: pg.anns || [] };
  }
  B.refreshAll(); B.buildAnnotList();
  B.status('已' + (enhance ? '增強' : '光柵化') + ' ' + idx.length + ' 頁（' + dpi + ' dpi）');
}

/* ---------- 工作階段儲存/還原/復原 ---------- */
function collectSessionDocs() {
  return B.docs.map(d => ({
    name: d.name,
    path: d.sources && d.sources[0] ? d.sources[0].path : null,
    page: d.current || 0,
    scale: d.scale || 1.2
  })).filter(d => d.path);
}
async function loadSessions() {
  try {
    const s = await window.api.storeGet();
    return (s.v6sessions || []).map(x => V6.sessionValidate(x)).filter(Boolean);
  } catch (e) { return []; }
}
async function saveSessions(sessions) {
  await window.api.storeSet({ v6sessions: sessions });
}
async function restoreSession(session) {
  const valid = V6.sessionValidate(session);
  if (!valid) { B.status('工作階段資料不完整，無法還原'); return 0; }
  let opened = 0;
  for (const d of valid.docs) {
    const f = await window.api.readFilePath(d.path);
    if (!f) { B.status('找不到檔案：' + d.path); continue; }
    await B.openDocument(f.name, f.bytes, f.path, true);
    // v12.1：還原不套用舊倍率/殘留捲動，重新符合寬度完整顯示
    if (B.restoreView) B.restoreView(d.page, d.scale);
    else { B.setCurrent(Math.min(d.page, B.pages.length - 1)); B.renderPage(); }
    opened++;
  }
  if (opened && valid.active < B.docs.length) {
    // 切到工作階段記錄的作用中文件（以開啟順序對應最後開啟的幾份）
    const target = B.docs.length - opened + Math.min(valid.active, opened - 1);
    if (target >= 0 && target !== B.activeDoc) await B.switchDoc(target);
  }
  B.status('工作階段已還原，開啟 ' + opened + ' / ' + valid.docs.length + ' 份文件');
  return opened;
}
let recoveryTimer = null;
function autosaveSecs() {
  const v = B.store && B.store.prefs ? B.store.prefs.autosaveRecovery : undefined;
  return v == null ? 20 : Math.max(0, Math.min(3600, Number(v) || 0));
}
function scheduleRecovery() { // 依偏好 autosaveRecovery 秒數排程，0=關閉；改偏好即重排
  clearTimeout(recoveryTimer);
  const secs = autosaveSecs();
  if (!secs) return;
  recoveryTimer = setTimeout(async () => { await autosaveRecovery(); scheduleRecovery(); },
    secs * 1000);
}
async function autosaveRecovery() {
  if (B.store && B.store.prefs && B.store.prefs.recoveryEnabled === false) return;
  if (!autosaveSecs()) return;
  B.saveDocState();
  const docs = collectSessionDocs();
  if (!docs.length) return;
  const session = V6.sessionSerialize('自動復原', docs, B.activeDoc);
  session.crashed = true; // 正常關閉時清除；異常結束時保留，下次啟動提示復原
  try { await window.api.storeSet({ v6recovery: session }); } catch (e) { /* ignore */ }
}
window.addEventListener('beforeunload', () => {
  try { window.api.storeSet({ v6recovery: null }); } catch (e) { /* ignore */ }
});
async function checkRecovery() {
  try {
    const s0 = await window.api.storeGet();
    if (s0 && s0.prefs && s0.prefs.recoveryEnabled === false) return;
    if (s0 && s0.prefs && s0.prefs.restoreSession === false) {
      // 偏好關閉還原提示：不跳窗，清掉復原指標避免日後開回來跳舊提示
      try { await window.api.storeSet({ v6recovery: null }); } catch (e) { /* ignore */ }
      return;
    }
  } catch (e) { /* ignore */ }
  try {
    const s = await window.api.storeGet();
    const rec = s.v6recovery && V6.sessionValidate(s.v6recovery);
    if (!rec || !s.v6recovery.crashed) return;
    const ok = await B.showModal('文件復原',
      '<p>上次程式異常結束，偵測到未關閉的工作狀態：</p><p class="hint">' +
      rec.docs.map(d => esc(d.name) + '（第 ' + (d.page + 1) + ' 頁）').join('<br>') +
      '</p><p>要還原這些文件與頁面嗎？</p>', '還原');
    await window.api.storeSet({ v6recovery: null });
    if (ok) await restoreSession(rec);
  } catch (e) { /* ignore */ }
}

/* ---------- 專用窗格 ---------- */
const navHistory = [];
window.addEventListener('pdf-nav', (e) => {
  const { page, doc } = e.detail || {};
  const last = navHistory[navHistory.length - 1];
  if (last && last.page === page && last.doc === doc) return;
  navHistory.push({ page, doc, time: new Date() });
  if (navHistory.length > 100) navHistory.shift();
  if ($('#side-history').classList.contains('active')) buildHistoryPane();
});
function paneRows(bodyId, rowsHtml, emptyMsg) {
  const box = $(bodyId);
  if (!box) return null;
  box.innerHTML = rowsHtml || ('<p class="hint">' + emptyMsg + '</p>');
  return box;
}
function buildHistoryPane() {
  const box = paneRows('#history-pane-body', navHistory.slice().reverse().map((h, ri) => {
    const i = navHistory.length - 1 - ri;
    const docName = B.docs[h.doc] ? B.docs[h.doc].name : '文件';
    return '<div class="pane-row" data-hist="' + i + '">' + esc(docName) + '　第 ' + (h.page + 1) + ' 頁' +
      '<small> ' + h.time.toLocaleTimeString('zh-TW') + '</small></div>';
  }).join(''), '尚無瀏覽歷史。翻頁後會記錄在這裡，點一下跳回。');
  if (!box) return;
  box.querySelectorAll('[data-hist]').forEach(el => el.addEventListener('click', async () => {
    const h = navHistory[parseInt(el.dataset.hist, 10)];
    if (h.doc !== B.activeDoc && B.docs[h.doc]) await B.switchDoc(h.doc);
    B.goPage(h.page);
  }));
}
async function buildSignaturesPane() {
  const box = $('#sig-pane-body');
  if (!box) return;
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後列出簽章欄位。</p>'; return; }
  const rows = [];
  B.sources.forEach(src => (src.fields || []).forEach(f => {
    if (/sign/i.test(f.type || '') || /sign|簽/i.test(f.name || '')) {
      rows.push('<div class="pane-row">✍ ' + esc(f.name) + '（' + esc(f.type) + '）' +
        (f.value ? '已簽署' : '未簽署') + '</div>');
    }
  }));
  box.innerHTML = (rows.length ? rows.join('') : '<p class="hint">這份文件沒有簽章欄位。</p>') +
    '<div class="row"><button id="v6-sig-verify">驗證文件簽章</button></div>' +
    '<div class="row"><button id="v6-sig-sign">數位簽章另存</button></div>';
  const v = $('#v6-sig-verify');
  if (v) v.addEventListener('click', () => {
    const fn = B.actions.v3VerifySig;
    if (fn) fn(); else B.status('簽章驗證功能未載入');
  });
  const s = $('#v6-sig-sign');
  if (s) s.addEventListener('click', () => B.actions.signDigital && B.actions.signDigital());
}
async function buildDestinationsPane() {
  const box = $('#dest-pane-body');
  if (!box) return;
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後列出目的地。</p>'; return; }
  let named = [];
  try {
    const dests = B.sources[0] && await B.sources[0].doc.getDestinations();
    if (dests) named = Object.keys(dests);
  } catch (e) { /* ignore */ }
  const bmRows = bms().map((b, i) =>
    '<div class="pane-row" data-dest-bm="' + i + '" style="padding-left:' + (8 + (b.depth || 0) * 14) + 'px">' +
    esc(b.title) + '　<small>第 ' + (b.page + 1) + ' 頁' + (b.zoom ? '・' + Math.round(b.zoom * 100) + '%' : '') + '</small></div>').join('');
  box.innerHTML = '<h4>書籤目的地</h4>' + (bmRows || '<p class="hint">尚無書籤。</p>') +
    '<h4>命名目的地</h4>' + (named.length
      ? named.slice(0, 100).map(n => '<div class="pane-row" data-dest-name="' + esc(n) + '">' + esc(n) + '</div>').join('')
      : '<p class="hint">文件內沒有命名目的地。</p>');
  box.querySelectorAll('[data-dest-bm]').forEach(el => el.addEventListener('click', () => {
    const b = bms()[parseInt(el.dataset.destBm, 10)];
    if (b) B.goPage(b.page);
  }));
  box.querySelectorAll('[data-dest-name]').forEach(el => el.addEventListener('click', async () => {
    try {
      const dest = await B.sources[0].doc.getDestination(el.dataset.destName);
      if (dest) B.goPage(await B.sources[0].doc.getPageIndex(dest[0]));
    } catch (e) { B.status('目的地跳轉失敗：' + e.message); }
  }));
}
async function pageContentString(pg) {
  const src = B.sources[pg.src];
  if (!src || !src.bytes) return '';
  const doc = await PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true });
  const page = doc.getPage(pg.srcIndex);
  const contents = page.node.Contents();
  if (!contents) return '';
  const streams = [];
  const collect = (obj) => {
    const looked = doc.context.lookup(obj);
    if (!looked) return;
    if (looked instanceof PDFLib.PDFArray) {
      for (let i = 0; i < looked.size(); i++) collect(looked.get(i));
    } else if (looked instanceof PDFLib.PDFRawStream) {
      try {
        const bytes = PDFLib.decodePDFRawStream(looked).decode();
        let str = '';
        for (let i = 0; i < bytes.length; i += 8192)
          str += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
        streams.push(str);
      } catch (e) { /* ignore */ }
    }
  };
  collect(contents);
  return streams.join('\n');
}
async function buildContentPane() {
  const box = $('#content-pane-body');
  if (!box) return;
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後列出本頁物件。</p>'; return; }
  const pg = B.pages[B.current];
  let imgCount = 0, textItems = 0, shapes = [], shapeBackend = '';
  if (!pg.blank && !pg.imageDataUrl) {
    try {
      const page = await B.sources[pg.src].doc.getPage(pg.srcIndex + 1);
      const ops = await page.getOperatorList();
      imgCount = ops.fnArray.filter(fn => fn === 85 || fn === 86).length;
      const { items } = await B.pageText(pg);
      textItems = items.length;
      /* v7：向量形狀解析（Rust sidecar 優先，JS fallback） */
      const content = await pageContentString(pg);
      if (content && window.Engine) {
        const r = await window.Engine.parseVectorShapesAsync(content.slice(0, 4000000));
        shapes = r.shapes || []; shapeBackend = r.backend || '';
      }
    } catch (e) { /* ignore */ }
  }
  const annRows = (pg.anns || []).map(a =>
    '<div class="pane-row" data-content-ann="' + a.id + '">' + esc(a.type) +
    (a.text ? '：' + esc(String(a.text).slice(0, 30)) : '') + '</div>').join('');
  const shapeRows = shapes.slice(0, 80).map((sh, i) =>
    '<div class="pane-row" data-content-shape="' + i + '">向量形狀 ' + (i + 1) + '（' +
    esc(sh.paint) + (sh.closed ? '・封閉' : '') + '・' +
    Math.round(sh.bbox[2]) + '×' + Math.round(sh.bbox[3]) + 'pt）</div>').join('');
  box.innerHTML = '<h4>第 ' + (B.current + 1) + ' 頁物件</h4>' +
    '<div class="pane-row">文字片段：' + textItems + ' 段</div>' +
    '<div class="pane-row">圖片物件：' + imgCount + ' 個（用首頁「圖像→編輯既有圖片」編輯）</div>' +
    '<div class="pane-row">向量形狀：' + shapes.length + ' 個（' +
      (shapeBackend === 'rust' ? 'Rust 核心解析' : 'JS 解析') + '）</div>' +
    (shapeRows ? '<h4>原有向量形狀（點選轉為可編輯形狀）</h4>' + shapeRows : '') +
    '<h4>註解/編輯物件（點選取）</h4>' + (annRows || '<p class="hint">本頁尚無註解物件。</p>') +
    '<p class="hint">向量形狀目前可解析列出並轉為形狀註解編輯；直接改寫原有向量內容串流仍為部分完成。</p>';
  box.querySelectorAll('[data-content-ann]').forEach(el => el.addEventListener('click', () => {
    B.selectedId = parseInt(el.dataset.contentAnn, 10);
    B.multiSel.clear(); B.multiSel.add(B.selectedId);
    B.drawOverlay(); B.updateProps();
  }));
  box.querySelectorAll('[data-content-shape]').forEach(el => el.addEventListener('click', () => {
    const sh = shapes[parseInt(el.dataset.contentShape, 10)];
    if (!sh) return;
    const hex = (c) => c ? '#' + c.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('') : '#d32f2f';
    if (sh.points && sh.points.length >= 2) {
      B.addAnn({ type: sh.closed ? 'polygon' : 'polyline', points: sh.points,
        color: hex(sh.paint === 'fill' ? sh.fill : sh.stroke),
        lineWidth: Math.max(1, sh.lineWidth || 1), opacity: 1 });
      B.status('已把向量形狀轉為可編輯形狀註解（原圖形仍在底層，另存時疊加）');
    }
  }));
}
function buildStampsPane() {
  const box = $('#stamps-pane-body');
  if (!box) return;
  const sel = $('#opt-stamp');
  const catalog = window.StampCore ? window.StampCore.STAMPS : [];
  const cats = window.StampCore ? window.StampCore.CATEGORIES : [];
  const preview = (st) => {
    const radius = st.shape === 'oval' || st.shape === 'circle' ? '50%'
      : st.shape === 'rounded' ? '12px' : '3px';
    const border = st.border === 'dashed' ? '2.5px dashed ' + st.color
      : '2.5px solid ' + st.color;
    const inner = st.border === 'double'
      ? 'box-shadow:inset 0 0 0 3px var(--surface,#fff),inset 0 0 0 4.5px ' + st.color + ';' : '';
    const today = new Date().toISOString().slice(0, 10);
    const author = (B.store.prefs && B.store.prefs.author) || '姓名';
    const text = String(st.text).replace('{日期}', today).replace('{姓名}', author)
      .replace('{時間}', '09:30').split('\n').join('<br>');
    return '<span class="stamp-preview" style="border:' + border + ';border-radius:' + radius +
      ';color:' + st.color + ';' + inner + '">' + text + '</span>';
  };
  let html = '<h4>圖章調色盤（點預覽，立即在頁面蓋章）</h4>' +
    '<p class="hint">共 ' + catalog.length + ' 種內建樣式，依用途分類；顏色、形狀與邊框就是蓋下去的樣子。</p>';
  cats.forEach(cat => {
    html += '<h5 class="stamp-cat">' + esc(cat) + '</h5><div class="stamp-grid">';
    catalog.filter(st => st.category === cat).forEach(st => {
      html += '<button type="button" class="stamp-card' +
        (sel && sel.value === st.id ? ' active' : '') + '" data-stamp="' + esc(st.id) +
        '" title="' + esc(st.label) + '">' + preview(st) +
        '<small>' + esc(st.label) + '</small></button>';
    });
    html += '</div>';
  });
  const customs = B.store.stamps || [];
  if (customs.length) {
    html += '<h5 class="stamp-cat">自訂圖章</h5><div class="stamp-grid">';
    customs.forEach((cs, i) => {
      const label = cs.text || '圖片圖章';
      const inner = cs.dataUrl
        ? '<img class="stamp-preview-img" src="' + cs.dataUrl + '" alt="">'
        : '<span class="stamp-preview" style="border:2.5px solid #c62828;border-radius:3px;color:#c62828">' +
          esc(label.slice(0, 12)) + '</span>';
      html += '<button type="button" class="stamp-card' +
        (sel && sel.value === 'custom:' + i ? ' active' : '') +
        '" data-stamp="custom:' + i + '">' + inner + '<small>' + esc(label.slice(0, 16)) + '</small></button>';
    });
    html += '</div>';
  }
  html += '<div class="row"><button id="v6-stamp-custom">＋ 自訂圖章</button></div>';
  box.innerHTML = html;
  box.querySelectorAll('[data-stamp]').forEach(el => el.addEventListener('click', () => {
    if (sel) sel.value = el.dataset.stamp;
    if (B.syncStampLabel) B.syncStampLabel();
    box.querySelectorAll('.stamp-card').forEach(c => c.classList.toggle('active', c === el));
    B.setTool('stamp');
    B.status('已選圖章，點頁面蓋章');
  }));
  const c = $('#v6-stamp-custom');
  if (c) c.addEventListener('click', () => B.actions.customStamp && B.actions.customStamp());
}
function buildStylesPane() {
  const box = $('#styles-pane-body');
  if (!box) return;
  const presets = [
    { name: '紅筆標記', color: '#d32f2f', size: 16, width: 2, opacity: 100 },
    { name: '螢光黃', color: '#ffee58', size: 16, width: 6, opacity: 60 },
    { name: '藍色註解', color: '#1565c0', size: 14, width: 2, opacity: 100 },
    { name: '綠色核准', color: '#2e7d32', size: 16, width: 3, opacity: 100 },
    { name: '黑色細線', color: '#000000', size: 12, width: 1, opacity: 100 },
    { name: '紫色校對', color: '#6a1b9a', size: 14, width: 2, opacity: 90 }
  ];
  box.innerHTML = '<h4>註解樣式調色盤（點套用到工具預設）</h4>' +
    presets.map((p, i) => '<div class="pane-row" data-style="' + i + '">' +
      '<span class="style-swatch" style="background:' + p.color + '"></span>' + p.name +
      ' <small>' + p.size + 'pt・線寬 ' + p.width + '・不透明 ' + p.opacity + '%</small></div>').join('') +
    '<p class="hint">套用後，新畫的註解/形狀/文字會用這個顏色、字級與線寬。</p>';
  box.querySelectorAll('[data-style]').forEach(el => el.addEventListener('click', () => {
    const p = presets[parseInt(el.dataset.style, 10)];
    const set = (id, v) => {
      const input = $(id);
      if (input) { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); }
    };
    set('#opt-color', p.color); set('#opt-size', p.size);
    set('#opt-linewidth', p.width); set('#opt-opacity', p.opacity);
    B.status('已套用樣式：' + p.name);
  }));
}
async function buildLinksPane() {
  const box = $('#links-pane-body');
  if (!box) return;
  if (!B.pages.length) { box.innerHTML = '<p class="hint">開啟 PDF 後列出連結。</p>'; return; }
  box.innerHTML = '<p class="hint">掃描連結中…</p>';
  const rows = [];
  B.pages.forEach((pg, pi) => (pg.anns || []).forEach(a => {
    if (a.type === 'link') rows.push({ page: pi, label: a.url || ('跳到第 ' + ((a.targetPage || 0) + 1) + ' 頁'), url: a.url, target: a.targetPage });
  }));
  for (let i = 0; i < B.pages.length && rows.length < 300; i++) {
    const pg = B.pages[i];
    if (pg.blank || pg.imageDataUrl) continue;
    try {
      const page = await B.sources[pg.src].doc.getPage(pg.srcIndex + 1);
      const annots = await page.getAnnotations();
      annots.filter(a => a.subtype === 'Link').forEach(a => {
        rows.push({ page: i, label: a.url || '內部連結', url: a.url, dest: a.dest });
      });
    } catch (e) { /* ignore */ }
  }
  box.innerHTML = '<h4>連結（' + rows.length + '）</h4>' + (rows.length
    ? rows.map((r, i) => '<div class="pane-row" data-link="' + i + '">第 ' + (r.page + 1) + ' 頁　' + esc(r.label) + '</div>').join('')
    : '<p class="hint">這份文件沒有連結。用註解分頁「連結」工具新增。</p>');
  box.querySelectorAll('[data-link]').forEach(el => el.addEventListener('click', async () => {
    const r = rows[parseInt(el.dataset.link, 10)];
    if (r.url) window.api.openExternal(r.url);
    else if (r.target != null) B.goPage(r.target);
    else if (r.dest) {
      try {
        const dest = typeof r.dest === 'string'
          ? await B.sources[0].doc.getDestination(r.dest) : r.dest;
        if (dest) B.goPage(await B.sources[0].doc.getPageIndex(dest[0]));
      } catch (e) { B.goPage(r.page); }
    } else B.goPage(r.page);
  }));
}
const PANE_BUILDERS = {
  signatures: buildSignaturesPane, destinations: buildDestinationsPane,
  /* content 由 v8 物件樹接管 */ stamps: buildStampsPane, styles: buildStylesPane,
  history: buildHistoryPane, links: buildLinksPane
};
document.querySelectorAll('#side-tabs button[data-side]').forEach(btn => {
  btn.addEventListener('click', () => {
    const build = PANE_BUILDERS[btn.dataset.side];
    if (build) Promise.resolve(build()).catch(e => B.status('窗格載入失敗：' + e.message));
  });
});

Object.assign(B.actions, v6actions);
window.V6Layer = { actions: v6actions, restoreSession, autosaveRecovery, checkRecovery, navHistory, rescheduleRecovery: scheduleRecovery };

/* 啟動：復原提示 + 定期自動保存工作狀態 */
setTimeout(() => { checkRecovery(); }, 600);
scheduleRecovery();
window.addEventListener('pdf-nav', () => {
  if (!autosaveSecs()) return;
  clearTimeout(recoveryTimer);
  recoveryTimer = setTimeout(async () => { await autosaveRecovery(); scheduleRecovery(); }, 3000);
});
