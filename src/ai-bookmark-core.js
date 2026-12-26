/* 繁中 PDF 編輯器 #134 AI 智能書籤純邏輯核心（瀏覽器與 Node 共用）。
混合式：先以大字/編號標題行預篩候選，再請 AI 挑選章節與層級；
候選太少時改依頁分段送全文。AI 輸出嚴格驗證，格式錯誤走修復，
套用前逐筆核對標題真的出現在該頁。UI 在 src/renderer/ai-bookmark.js。 */
(function (global) {
'use strict';
var MAX_BOOKMARKS = 500;
/* 深度選項（wang 2026-12-26）：大綱／大綱+1子層／+2子層／+3子層，
   對應最大層級 0／1／2／3；預設大綱+1子層。
   舊值 chapter/section/deep 保留對應，舊設定不遺失。 */
var DEPTH_MODES = {
outline: { maxDepth: 0, label: '大綱'},
outline1: { maxDepth: 1, label: '大綱+1子層'},
outline2: { maxDepth: 2, label: '大綱+2子層'},
outline3: { maxDepth: 3, label: '大綱+3子層'},
chapter: { maxDepth: 0, label: '大綱'},
section: { maxDepth: 1, label: '大綱+1子層'},
deep: { maxDepth: 3, label: '大綱+3子層'}
};
function maxDepthOf(mode) {
return (DEPTH_MODES[mode] || DEPTH_MODES.outline1).maxDepth;
}
function cleanTitle(s) {
return String(s == null? '': s).replace(/\s+/g, ' ').trim();
}
/* 核對用正規化：去空白與標點，容忍擷取文字的斷行/間距差異 */
function matchKey(s) {
return String(s == null? '': s).toLowerCase()
.replace(/[\s　，。、：；・·\-–—_()（）\[\]「」『』"']/g, '');
}
var NUMBERED = /^(\d+(\.\d+){0,3}[.、\s]|第[一二三四五六七八九十百千\d]+[章節篇部卷回]|附錄|Appendix|Chapter\s+\d+|Section\s+\d+|[一二三四五六七八九十]+、)/i;
/* 候選標題行萃取。
pagesLines: [{page(0-based), lines:[{text,h}]}]（h=字高）
規則：字高明顯大於內文（中位數）或編號開頭，長度合理，非純數字/頁碼行。 */
function extractCandidates(pagesLines, opts) {
opts = opts || {};
var maxLen = opts.maxLen || 80;
var heights = [];
(pagesLines || []).forEach(function (p) {
(p.lines || []).forEach(function (l) {
if (l.h > 0 && cleanTitle(l.text).length >= 4) heights.push(l.h);
});
});
heights.sort(function (a, b) { return a - b;});
var body = heights.length? heights[Math.floor(heights.length / 2)]: 12;
var bigAt = Math.max(body * 1.18, body + 1.5);
var seen = {}, out = [];
(pagesLines || []).forEach(function (p) {
(p.lines || []).forEach(function (l) {
var t = cleanTitle(l.text);
if (t.length < 2 || t.length > maxLen) return;
if (/^[\d\s.,，。、:：;；\-–—/]+$/.test(t)) return; // 純數字/頁碼
var numbered = NUMBERED.test(t);
var big = (l.h || 0) >= bigAt;
if (!numbered &&!big) return;
var key = p.page + '|' + t;
if (seen[key]) return;
seen[key] = 1;
out.push({ page: p.page, title: t, size: Math.round((l.h || body) * 10) / 10,
numbered: numbered});
});
});
return out;
}
/* 依頁分段：不切頁，累積到 maxChars 為一段，保留【第N頁】標記 */
function chunkPages(pageTexts, maxChars) {
maxChars = maxChars || 6000;
var chunks = [], cur = [], chars = 0;
(pageTexts || []).forEach(function (p) {
var seg = '【第 ' + (p.page + 1) + ' 頁】\n' + (p.text || '');
if (cur.length && chars + seg.length > maxChars) {
chunks.push(cur); cur = []; chars = 0;
}
cur.push({ page: p.page, text: p.text || '', seg: seg});
chars += seg.length;
});
if (cur.length) chunks.push(cur);
return chunks.map(function (c) {
return { fromPage: c[0].page, toPage: c[c.length - 1].page,
text: c.map(function (x) { return x.seg;}).join('\n\n')};
});
}
function chunkCandidates(candidates, maxChars, maxCount) {
maxChars = maxChars || 6000; maxCount = maxCount || 200;
var chunks = [], cur = [], chars = 0;
(candidates || []).forEach(function (c) {
var len = c.title.length + 16;
if (cur.length && (chars + len > maxChars || cur.length >= maxCount)) {
chunks.push(cur); cur = []; chars = 0;
}
cur.push(c); chars += len;
});
if (cur.length) chunks.push(cur);
return chunks;
}
function buildMessages(input) {
var maxDepth = maxDepthOf(input.depthMode);
var system = '你是 PDF 文件的書籤製作助手。依文件內容判斷章節結構，' +
'只輸出一個 JSON 物件：{"bookmarks":[{"title":"標題","page":頁碼,"depth":0}]}，' +
'不要輸出任何其他文字、不要寫程式碼。規則：\n' +
'- title 必須用文件中的標題原文，不要改寫、不要編造不存在的標題。\n' +
'- page 是實際頁碼（【第N頁】的 N，或候選行標示的頁碼），' +
'不要用目錄頁上印的頁碼。\n' +
'- depth 是層級：0=大綱、1=大綱的第1子層、2=第2子層、3=第3子層；本次至多 ' + maxDepth +
'，子層緊接在父層後面，層級一次最多深一層。\n' +
'- 依頁碼順序排列；同一標題只出現一次；不確定是不是標題就不要放。\n' +
'- 本段若沒有章節標題，回 {"bookmarks":[]}，不要編造。';
var head = '文件：' + (input.docName || '未命名') + '，共 ' + input.pageCount +
' 頁' + (input.parts > 1
? '（本次為第 ' + input.part + '/' + input.parts + ' 段，只處理本段內容）'
: '') + '。\n\n';
var body;
if (input.candidates) {
body = '以下是程式預篩的候選標題行（頁碼｜字級｜標題），' +
'請從中挑出真正的章節標題並定層級，不要加入候選以外的標題：\n' +
input.candidates.map(function (c) {
return '第 ' + (c.page + 1) + ' 頁｜' + c.size + 'pt｜' + c.title;
}).join('\n');
} else {
body = '文件內容：\n' + (input.text || '');
}
return [{ role: 'system', content: system},
{ role: 'user', content: head + body}];
}
function parseReply(text) {
var s = String(text || '');
var m = s.match(/```(?:json)?\s*([\s\S]*?)```/);
if (m) s = m[1];
var start = s.search(/[{[]/);
var end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
if (start < 0 || end <= start) throw new Error('回覆中找不到 JSON 書籤清單');
var obj = JSON.parse(s.slice(start, end + 1));
var list = Array.isArray(obj)? obj
: (obj.bookmarks || obj.actions || null);
if (!Array.isArray(list)) throw new Error('JSON 沒有 bookmarks 陣列');
return list.map(function (b) {
if (!b || typeof b!== 'object') return b;
return { title: b.title, page: b.page, depth: b.depth};
});
}
/* 嚴格驗證＋正規化；任一錯誤整批拒絕（不套用半套）。
回 {ok, errors, bookmarks:[{title,page(0-based),depth}]} */
function validateBookmarks(list, opts) {
opts = opts || {};
var pageCount = opts.pageCount || 0;
var maxDepth = opts.maxDepth == null? 3: opts.maxDepth;
var errors = [];
if (!Array.isArray(list) ||!list.length)
return { ok: false, errors: ['書籤清單為空'], bookmarks: []};
if (list.length > MAX_BOOKMARKS)
errors.push('書籤最多 ' + MAX_BOOKMARKS + ' 項');
var out = [];
list.forEach(function (b, i) {
var at = '第 ' + (i + 1) + ' 項';
if (!b || typeof b!== 'object') { errors.push(at + '：不是物件'); return;}
var title = cleanTitle(b.title);
if (!title || title.length > 120) {
errors.push(at + '：標題須為 1–120 字'); return;
}
if (!Number.isInteger(b.page) || b.page < 1 || b.page > pageCount) {
errors.push(at + '：頁碼須為 1–' + pageCount + ' 的整數'); return;
}
var depth = b.depth == null? 0: b.depth;
if (!Number.isInteger(depth) || depth < 0 || depth > 5) {
errors.push(at + '：層級須為 0–5 整數'); return;
}
out.push({ title: title, page: b.page - 1,
depth: Math.min(depth, maxDepth)});
});
if (errors.length) return { ok: false, errors: errors, bookmarks: []};
/* 層級不跳級正規化 */
var prev = -1;
out.forEach(function (b) {
b.depth = Math.max(0, Math.min(b.depth, prev + 1));
prev = b.depth;
});
return { ok: true, errors: [], bookmarks: out};
}
function repairMessages(messages, badReply, errors) {
return messages.concat([
{ role: 'assistant', content: String(badReply || '').slice(0, 4000)},
{ role: 'user', content: '上面的書籤清單未通過驗證：' + errors.join('；') +
'。請只輸出修正後的 JSON 物件 {"bookmarks":[...]}，不要其他文字。'}
]);
}
/* 多段合併：依頁碼穩定排序＋同名同頁去重＋層級正規化 */
function mergeSegments(lists) {
var seen = {}, flat = [];
(lists || []).forEach(function (list) {
(list || []).forEach(function (b, i) {
var key = b.page + '|' + matchKey(b.title);
if (seen[key]) return;
seen[key] = 1;
flat.push({ b: b, i: flat.length});
});
});
flat.sort(function (x, y) {
return (x.b.page - y.b.page) || (x.i - y.i);
});
var prev = -1;
return flat.map(function (x) {
var b = { title: x.b.title, page: x.b.page, depth: x.b.depth || 0};
b.depth = Math.max(0, Math.min(b.depth, prev + 1));
prev = b.depth;
return b;
});
}
/* 逐筆核對標題真的出現在該頁（正規化後包含比對） */
function verifyTitles(bookmarks, pageTexts) {
var byPage = {};
(pageTexts || []).forEach(function (p) {
byPage[p.page] = matchKey(p.text);
});
return (bookmarks || []).map(function (b) {
var hay = byPage[b.page];
var verified = hay!= null && matchKey(b.title).length >= 2 &&
hay.indexOf(matchKey(b.title)) >= 0;
return { title: b.title, page: b.page, depth: b.depth || 0,
verified:!!verified};
});
}
/* 與既有書籤合併。append：逐筆插入第一個頁碼更大的既有書籤前
（保留階層順序），同名同頁同層去重；replace：整批換掉。 */
function mergeWithExisting(existing, generated, mode) {
var gen = (generated || []).map(function (b) {
return { title: b.title, page: b.page, depth: b.depth || 0};
});
if (mode === 'replace') return { bookmarks: gen, added: gen.length, skipped: 0};
var out = (existing || []).map(function (b) { return Object.assign({}, b);});
var added = 0, skipped = 0;
gen.forEach(function (b) {
var dup = out.some(function (e) {
return e.page === b.page && (e.depth || 0) === b.depth &&
matchKey(e.title) === matchKey(b.title);
});
if (dup) { skipped++; return;}
var at = out.findIndex(function (e) { return e.page > b.page;});
if (at < 0) at = out.length;
out.splice(at, 0, b);
added++;
});
return { bookmarks: out, added: added, skipped: skipped};
}
/* 主流程：分段呼叫 chatFn(messages)->{text}|string，驗證失敗修復至多 2 次。
shouldStop() 在段與段之間檢查；停止回 {stopped:true}，呼叫端不套用。 */
async function generateBookmarks(opts) {
var maxDepth = maxDepthOf(opts.depthMode);
var useCandidates = opts.candidates && opts.candidates.length >= 3;
var chunks = useCandidates
? chunkCandidates(opts.candidates, opts.maxChars).map(function (c) {
return { candidates: c};
})
: chunkPages(opts.pageTexts, opts.maxChars).map(function (c) {
return { text: c.text};
});
if (!chunks.length)
throw new Error('文件沒有可讀的文字，無法產生書籤。掃描檔請先做 OCR 文字辨識再試。');
var lists = [];
for (var i = 0; i < chunks.length; i++) {
if (opts.shouldStop && opts.shouldStop())
return { stopped: true, bookmarks: [], parts: chunks.length};
if (opts.onProgress)
opts.onProgress(i, chunks.length);
var messages = buildMessages({
docName: opts.docName, pageCount: opts.pageCount,
depthMode: opts.depthMode, part: i + 1, parts: chunks.length,
candidates: chunks[i].candidates, text: chunks[i].text
});
var done = null, lastErr = null;
for (var attempt = 0; attempt < 3 &&!done; attempt++) {
if (attempt > 0 && opts.shouldStop && opts.shouldStop())
return { stopped: true, bookmarks: [], parts: chunks.length};
var r = await opts.chatFn(messages);
var reply = typeof r === 'string'? r: ((r && r.text) || '');
try {
var parsed = parseReply(reply);
if (!parsed.length) { done = []; continue; } // 本段無章節是正常結果
var v = validateBookmarks(parsed,
{ pageCount: opts.pageCount, maxDepth: maxDepth});
if (v.ok) done = v.bookmarks;
else {
lastErr = v.errors;
messages = repairMessages(messages, reply, v.errors);
}
} catch (e) {
lastErr = [e.message];
messages = repairMessages(messages, reply, lastErr);
}
}
if (!done)
throw new Error('AI 回覆格式不正確（' + ((lastErr || []).join('；')) +
'）。請確認模型已啟動，或換大一點的模型再試一次。');
lists.push(done);
}
if (opts.shouldStop && opts.shouldStop())
return { stopped: true, bookmarks: [], parts: chunks.length};
var merged = mergeSegments(lists);
if (!merged.length)
throw new Error('AI 沒有從這份文件判斷出章節標題，未產生書籤。可換深度或模型再試。');
/* 總數上限在合併後再守一次，分段不可繞過（避免套用卡死） */
var truncated = Math.max(0, merged.length - MAX_BOOKMARKS);
return { stopped: false, bookmarks: merged.slice(0, MAX_BOOKMARKS),
truncated: truncated,
parts: chunks.length, usedCandidates:!!useCandidates};
}
var api = {
MAX_BOOKMARKS: MAX_BOOKMARKS, DEPTH_MODES: DEPTH_MODES,
maxDepthOf: maxDepthOf, cleanTitle: cleanTitle, matchKey: matchKey,
extractCandidates: extractCandidates, chunkPages: chunkPages,
chunkCandidates: chunkCandidates, buildMessages: buildMessages,
parseReply: parseReply, validateBookmarks: validateBookmarks,
repairMessages: repairMessages, mergeSegments: mergeSegments,
verifyTitles: verifyTitles, mergeWithExisting: mergeWithExisting,
generateBookmarks: generateBookmarks
};
if (typeof module!== 'undefined' && module.exports) module.exports = api;
global.AiBookmarkCore = api;
})(typeof window!== 'undefined'? window: globalThis);
