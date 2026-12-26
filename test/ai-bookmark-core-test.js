/* #134 AI 智能書籤核心：候選預篩/分段/驗證/核對/合併/產生流程（mock AI）。 */
const C = require('../src/ai-bookmark-core.js');
let pass = 0, fail = 0;
const check = (n, ok, d) => { ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };

/* 深度選項：大綱/+1/+2/+3子層對應最大層級 0/1/2/3，舊值對應不遺失 */
check('深度選項文字', C.DEPTH_MODES.outline.label === '大綱' &&
  C.DEPTH_MODES.outline1.label === '大綱+1子層' &&
  C.DEPTH_MODES.outline2.label === '大綱+2子層' &&
  C.DEPTH_MODES.outline3.label === '大綱+3子層');
check('深度選項層級上限', C.maxDepthOf('outline') === 0 &&
  C.maxDepthOf('outline1') === 1 && C.maxDepthOf('outline2') === 2 &&
  C.maxDepthOf('outline3') === 3);
check('舊深度值對應', C.maxDepthOf('chapter') === 0 &&
  C.maxDepthOf('section') === 1 && C.maxDepthOf('deep') === 3 &&
  C.maxDepthOf('未知') === 1);
check('提示詞層級上限跟選項走', C.buildMessages(
  { depthMode: 'outline2', pageCount: 2, text: 'x' })[0].content
  .includes('本次至多 2') && C.buildMessages(
  { depthMode: 'outline', pageCount: 2, text: 'x' })[0].content
  .includes('本次至多 0'));

/* 候選預篩：大字與編號行入選，內文/頁碼行不入選 */
const pagesLines = [
  { page: 0, lines: [
    { text: '第一章 總則', h: 20 },
    { text: '這是內文，說明本文件目的與適用範圍等等。', h: 11 },
    { text: '1.1 適用範圍', h: 14 },
    { text: '更多內文內容，繼續說明細節與注意事項。', h: 11 },
    { text: '1', h: 11 } ] },
  { page: 1, lines: [
    { text: '第二章 操作', h: 20 },
    { text: '操作步驟的內文說明，包含許多細節。', h: 11 },
    { text: '2.1 開機', h: 11 } ] }
];
const cand = C.extractCandidates(pagesLines);
check('候選含大字章標題', cand.some(c => c.title === '第一章 總則' && c.page === 0));
check('候選含編號節標題（小字亦可）', cand.some(c => c.title === '2.1 開機'));
check('候選不含內文', !cand.some(c => c.title.includes('內文')));
check('候選不含頁碼行', !cand.some(c => c.title === '1'));

/* 依頁分段不切頁 */
const pageTexts = Array.from({ length: 6 }, (_, i) =>
  ({ page: i, text: '第' + (i + 1) + '頁內容'.repeat(60) }));
const chunks = C.chunkPages(pageTexts, 900);
check('分段多段且不切頁', chunks.length > 1 &&
  chunks.every(c => c.text.includes('【第 ' + (c.fromPage + 1) + ' 頁】')));
check('分段涵蓋全部頁', chunks[0].fromPage === 0 &&
  chunks[chunks.length - 1].toPage === 5);

/* 驗證：頁碼越界/空清單拒絕，層級跳級正規化，深度上限 */
check('頁碼越界拒絕', !C.validateBookmarks(
  [{ title: 'x', page: 99, depth: 0 }], { pageCount: 10 }).ok);
check('空清單拒絕', !C.validateBookmarks([], { pageCount: 10 }).ok);
const norm = C.validateBookmarks([
  { title: '第一章', page: 1, depth: 3 },
  { title: '1.1 範圍', page: 2, depth: 4 },
  { title: '第二章', page: 3, depth: 0 }],
  { pageCount: 10, maxDepth: 1 });
check('層級跳級正規化＋深度上限', norm.ok &&
  norm.bookmarks.map(b => b.depth).join() === '0,1,0',
  JSON.stringify(norm.bookmarks.map(b => b.depth)));
check('頁碼轉 0-based', norm.bookmarks[0].page === 0);

/* 解析：圍欄/物件/陣列/actions 形狀 */
check('parseReply 圍欄', C.parseReply('```json\n{"bookmarks":[{"title":"a","page":1}]}\n```')[0].title === 'a');
check('parseReply 陣列', C.parseReply('[{"title":"b","page":2,"depth":1}]')[0].depth === 1);
let threw = false; try { C.parseReply('抱歉'); } catch (e) { threw = true; }
check('parseReply 無 JSON 拋錯', threw);

/* 核對標題在該頁 */
const verified = C.verifyTitles([
  { title: '第一章 總則', page: 0, depth: 0 },
  { title: '不存在的標題', page: 0, depth: 0 }],
  [{ page: 0, text: '第一章　總則\n內文' }]);
check('核對到標記 verified', verified[0].verified === true);
check('核對不到標記未驗證', verified[1].verified === false);

/* 合併既有：append 去重＋插入順序，replace 整批 */
const existing = [{ title: '舊章', page: 4, depth: 0 }];
const gen = [{ title: '第一章', page: 0, depth: 0 },
  { title: '舊章', page: 4, depth: 0 },
  { title: '第二章', page: 2, depth: 0 }];
const appended = C.mergeWithExisting(existing, gen, 'append');
check('append 去重', appended.added === 2 && appended.skipped === 1);
check('append 依頁插入', appended.bookmarks.map(b => b.title).join() ===
  '第一章,第二章,舊章', appended.bookmarks.map(b => b.title).join());
const replaced = C.mergeWithExisting(existing, gen, 'replace');
check('replace 整批換掉', replaced.bookmarks.length === 3 &&
  !replaced.bookmarks.some(b => b.title === '舊章' && b.page === 4 && replaced.added !== 3));

/* 產生流程：mock AI 候選模式 */
(async () => {
  let calls = 0;
  const mockChat = async (messages) => {
    calls++;
    const user = messages[1].content;
    check('prompt 含候選與頁碼規則', user.includes('候選標題行'));
    return { text: JSON.stringify({ bookmarks: [
      { title: '第一章 總則', page: 1, depth: 0 },
      { title: '1.1 適用範圍', page: 1, depth: 1 },
      { title: '第二章 操作', page: 2, depth: 0 }] }) };
  };
  const r = await C.generateBookmarks({ chatFn: mockChat, candidates: cand,
    pageTexts: [{ page: 0, text: '第一章 總則 1.1 適用範圍' },
      { page: 1, text: '第二章 操作' }],
    depthMode: 'section', pageCount: 2, docName: 'a.pdf' });
  check('mock 產生三筆', !r.stopped && r.bookmarks.length === 3 && calls === 1);
  check('mock 產生層級', r.bookmarks.map(b => b.depth).join() === '0,1,0');

  /* 格式錯誤走修復 */
  let n = 0;
  const flaky = async () => (++n === 1)
    ? { text: '不是 JSON' }
    : { text: '{"bookmarks":[{"title":"第一章 總則","page":1,"depth":0}]}' };
  const r2 = await C.generateBookmarks({ chatFn: flaky, candidates: cand,
    pageTexts: [], depthMode: 'chapter', pageCount: 2 });
  check('壞格式修復後成功', r2.bookmarks.length === 1 && n === 2);

  /* 一直壞格式：拋錯不套用 */
  let err = null;
  try {
    await C.generateBookmarks({ chatFn: async () => ({ text: 'x' }),
      candidates: cand, pageTexts: [], depthMode: 'section', pageCount: 2 });
  } catch (e) { err = e; }
  check('一直壞格式拋錯', !!err && /格式不正確/.test(err.message));

  /* 停止：段間檢查，停止不回書籤 */
  const many = Array.from({ length: 30 }, (_, i) =>
    ({ page: i, title: '第' + (i + 1) + '章 標題' + 'x'.repeat(40), size: 20 }));
  let stopAfterFirst = false;
  const r3 = await C.generateBookmarks({
    chatFn: async () => { stopAfterFirst = true;
      return { text: '{"bookmarks":[{"title":"a","page":1,"depth":0}]}' }; },
    candidates: many, pageTexts: [], depthMode: 'section', pageCount: 30,
    maxChars: 300, shouldStop: () => stopAfterFirst });
  check('停止後不套用', r3.stopped === true && r3.bookmarks.length === 0);

  /* 多段合併去重 */
  const merged = C.mergeSegments([
    [{ title: '第一章', page: 0, depth: 0 }],
    [{ title: '第一章', page: 0, depth: 0 },
     { title: '第二章', page: 5, depth: 0 }]]);
  check('多段合併去重', merged.length === 2);

  /* 無文字拋白話錯誤 */
  let err2 = null;
  try {
    await C.generateBookmarks({ chatFn: async () => ({ text: '{}' }),
      candidates: [], pageTexts: [], depthMode: 'section', pageCount: 2 });
  } catch (e) { err2 = e; }
  check('無文字提示 OCR', !!err2 && /OCR/.test(err2.message));

  /* 某段無章節回空清單：不整批失敗 */
  let seg = 0;
  const r4 = await C.generateBookmarks({
    chatFn: async () => (++seg === 1)
      ? { text: '{"bookmarks":[]}' }
      : { text: '{"bookmarks":[{"title":"第二章 操作","page":2,"depth":0}]}' },
    candidates: many, pageTexts: [], depthMode: 'section', pageCount: 30,
    maxChars: 300 });
  check('空段不整批失敗', !r4.stopped && r4.bookmarks.length >= 1);

  /* 全部段皆空：白話拋錯 */
  let err3 = null;
  try {
    await C.generateBookmarks({ chatFn: async () => ({ text: '{"bookmarks":[]}' }),
      candidates: cand, pageTexts: [], depthMode: 'section', pageCount: 2 });
  } catch (e) { err3 = e; }
  check('全空拋白話錯誤', !!err3 && /沒有.*章節/.test(err3.message));

  /* 總數上限合併後守住，分段不可繞過 */
  const big = Array.from({ length: 600 }, (_, i) =>
    ({ page: i, title: '第' + (i + 1) + '章 標題' + 'y'.repeat(30), size: 20 }));
  const r5 = await C.generateBookmarks({
    chatFn: async (msgs) => {
      const pages = [...msgs[1].content.matchAll(/第 (\d+) 頁｜/g)]
        .map(m => Number(m[1]));
      return { text: JSON.stringify({ bookmarks: pages.map(p =>
        ({ title: '標題頁' + p, page: p, depth: 0 })) }) };
    },
    candidates: big, pageTexts: [], depthMode: 'chapter', pageCount: 600,
    maxChars: 100000 });
  check('總數上限截斷', r5.bookmarks.length === C.MAX_BOOKMARKS &&
    r5.truncated === 600 - C.MAX_BOOKMARKS);

  console.log(pass + '/' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
