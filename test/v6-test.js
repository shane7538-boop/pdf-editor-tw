/* v6 測試：書籤批次工具、頁面操作、工作階段、註解摘要，
   以及匯出端書籤縮放/網址動作、正規化尺寸、邊距裁切的存檔重開驗證。 */
const L = require('@cantoo/pdf-lib');
const fontkit = require('@cantoo/fontkit');
const fs = require('fs');
const path = require('path');
const V6 = require('../src/v6-core.js');
const ExportCore = require('../src/export-core.js');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name + (detail ? ' — ' + detail : '')); }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

(async () => {
  const bms = [
    { title: 'Chapter One', page: 0, depth: 0 },
    { title: 'overview', page: 2, depth: 1 },
    { title: 'Chapter One', page: 0, depth: 0 },
    { title: 'Appendix', page: 9, depth: 0 },
    { title: '壞書籤', page: 99, depth: 3 }
  ];
  check('加前後綴', V6.bmAddPrefixSuffix(bms, 'Skydio ', '（修訂版）')[0].title === 'Skydio Chapter One（修訂版）');
  const fr = V6.bmFindReplace(bms, 'Chapter', '章節');
  check('尋找取代', fr.count === 2 && fr.bookmarks[0].title === '章節 One', 'count=' + fr.count);
  check('大小寫 upper', V6.bmChangeCase(bms, 'upper')[1].title === 'OVERVIEW');
  check('大小寫 title', V6.bmChangeCase(bms, 'title')[1].title === 'Overview');
  check('加頁碼後綴', V6.bmAddPageNumbers(bms, 'suffix')[1].title === 'overview（第 3 頁）');
  check('移除頁碼', V6.bmAddPageNumbers(V6.bmAddPageNumbers(bms, 'suffix'), 'remove')[1].title === 'overview');
  check('依頁排序', V6.bmSort(bms, 'page')[3].title === 'Appendix');
  const dd = V6.bmDedupe(bms);
  check('去重複', dd.removed === 1 && dd.bookmarks.length === 4);
  const dl = V6.bmDeleteLevel(bms, 0);
  check('刪層級子層上提', dl.removed === 3 && dl.bookmarks[0].depth === 0 && dl.bookmarks[0].title === 'overview');
  const issues = V6.bmValidate(bms, 10);
  check('驗證抓出問題', issues.some(i => i.kind === 'page-out-of-range') &&
    issues.some(i => i.kind === 'duplicate') && issues.some(i => i.kind === 'depth-jump'),
    issues.map(i => i.kind).join(','));
  const txt = V6.bmExportText(bms.slice(0, 2));
  const back = V6.bmParseImport(txt);
  check('匯出匯入往返', back.length === 2 && back[1].depth === 1 && back[1].page === 2 && back[1].title === 'overview', txt.replace(/\n/g, '|'));
  check('匯出 HTML', V6.bmExportHtml(bms, '手冊').includes('Chapter One'));
  check('每 N 頁', V6.bmEveryNPages(25, 10, '第 {page} 頁').map(b => b.page).join(',') === '0,10,20');
  const heads = V6.bmFromHeadingLines([
    { page: 0, text: '第一章 總覽', size: 20 }, { page: 0, text: '1.1 概述', size: 15 },
    { page: 1, text: '內文大字', size: 11 }, { page: 2, text: '第二章 操作', size: 20 },
    { page: 2, text: '12345', size: 20 }
  ], { minSize: 14 });
  check('由標題產生', heads.length === 3 && heads[0].depth === 0 && heads[1].depth === 1 && heads[2].page === 2,
    JSON.stringify(heads));
  // 書籤升/降/拖曳整棵子樹（截圖情境：後續同層不可被誤掛）
  const bmShow = r => r.bookmarks.map(b => b.title + ':' + b.depth).join(',');
  const safety = () => [
    { title: 'Safety', page: 0, depth: 0 }, { title: 'Flying Safely', page: 0, depth: 1 },
    { title: 'Preflight', page: 0, depth: 1 }, { title: 'Environment', page: 0, depth: 1 },
    { title: 'Warnings', page: 0, depth: 1 }];
  check('升層後續同層留在原父層', bmShow(V6.bmOutdentMany(safety(), [1])) ===
    'Safety:0,Preflight:1,Environment:1,Warnings:1,Flying Safely:0',
    bmShow(V6.bmOutdentMany(safety(), [1])));
  check('複選升層後續同層留在原父層', bmShow(V6.bmOutdentMany(safety(), [1, 2])) ===
    'Safety:0,Environment:1,Warnings:1,Flying Safely:0,Preflight:0',
    bmShow(V6.bmOutdentMany(safety(), [1, 2])));
  const tree = () => [
    { title: 'A', page: 0, depth: 0 }, { title: 'B', page: 0, depth: 0 },
    { title: 'B1', page: 0, depth: 1 }, { title: 'B2', page: 0, depth: 1 },
    { title: 'C', page: 0, depth: 0 }, { title: 'D', page: 0, depth: 0 }];
  check('拖曳父書籤整棵改順序', bmShow(V6.bmMoveMany(tree(), [1], 5, 'after')) ===
    'A:0,C:0,D:0,B:0,B1:1,B2:1', bmShow(V6.bmMoveMany(tree(), [1], 5, 'after')));
  check('拖曳父書籤整棵成子層', bmShow(V6.bmMoveMany(tree(), [1], 4, 'child')) ===
    'A:0,C:0,B:1,B1:2,B2:2,D:0', bmShow(V6.bmMoveMany(tree(), [1], 4, 'child')));
  check('降層整棵子樹', bmShow(V6.bmIndentMany(tree(), [1])) ===
    'A:0,B:1,B1:2,B2:2,C:0,D:0', bmShow(V6.bmIndentMany(tree(), [1])));
  check('左右拖曳升層整棵且不誤掛兄弟',
    bmShow(V6.bmMoveMany(safety(), [1], 2, 'after', 0)) ===
    'Safety:0,Preflight:1,Environment:1,Warnings:1,Flying Safely:0',
    bmShow(V6.bmMoveMany(safety(), [1], 2, 'after', 0)));
  check('左右拖曳降層整棵', bmShow(V6.bmMoveMany(tree(), [1], 5, 'after', 1)) ===
    'A:0,C:0,D:0,B:1,B1:2,B2:2', bmShow(V6.bmMoveMany(tree(), [1], 5, 'after', 1)));
  check('拖到自己子樹拒絕', V6.bmMoveMany(tree(), [1], 2, 'child').changed === false);
  // #118 原地左右拖曳多步改層級（整批原子性：任一步不合法整批不動）
  const deep = () => [
    { title: 'A', page: 0, depth: 0 }, { title: 'A1', page: 0, depth: 1 },
    { title: 'B', page: 0, depth: 0 }, { title: 'B1', page: 0, depth: 1 },
    { title: 'C', page: 0, depth: 0 }];
  check('原地右拖降一層整棵', bmShow(V6.bmShiftDepthMany(deep(), [2], 1)) ===
    'A:0,A1:1,B:1,B1:2,C:0', bmShow(V6.bmShiftDepthMany(deep(), [2], 1)));
  check('原地右拖多步降兩層', bmShow(V6.bmShiftDepthMany(deep(), [2], 2)) ===
    'A:0,A1:1,B:2,B1:3,C:0', bmShow(V6.bmShiftDepthMany(deep(), [2], 2)));
  check('原地左拖升層', bmShow(V6.bmShiftDepthMany(safety(), [1], -1)) ===
    'Safety:0,Preflight:1,Environment:1,Warnings:1,Flying Safely:0',
    bmShow(V6.bmShiftDepthMany(safety(), [1], -1)));
  check('複選一起拖改層級保持相對', bmShow(V6.bmShiftDepthMany(tree(), [4, 5], 1)) ===
    'A:0,B:0,B1:1,B2:1,C:1,D:1', bmShow(V6.bmShiftDepthMany(tree(), [4, 5], 1)));
  check('第一個書籤右拖降層不合法整批不動',
    V6.bmShiftDepthMany(tree(), [0], 1).changed === false &&
    bmShow(V6.bmShiftDepthMany(tree(), [0], 1)) === 'A:0,B:0,B1:1,B2:1,C:0,D:0');
  check('最上層左拖升層不合法整批不動',
    V6.bmShiftDepthMany(tree(), [1], -1).changed === false);
  check('多步第二步不合法整批不動（不改一半）',
    V6.bmShiftDepthMany(tree(), [1], 2).changed === false &&
    bmShow(V6.bmShiftDepthMany(tree(), [1], 2)) === 'A:0,B:0,B1:1,B2:1,C:0,D:0',
    bmShow(V6.bmShiftDepthMany(tree(), [1], 2)));
  check('複選含不合法者整批不動',
    V6.bmShiftDepthMany(tree(), [0, 4], 1).changed === false);

  const pages = [{ id: 1 }, { id: 2 }, { id: 3 }];
  check('複製頁面', V6.pageDuplicate(pages, 0).length === 4);
  check('反轉頁序', V6.pageReverse(pages).map(p => p.id).join(',') === '3,2,1');
  check('交換頁面', V6.pageSwap(pages, 0, 2).map(p => p.id).join(',') === '3,2,1');
  const dups = V6.findDuplicatePages([
    { hash: V6.hashText('same text'), w: 595, h: 842 },
    { hash: V6.hashText('other'), w: 595, h: 842 },
    { hash: V6.hashText('same text'), w: 595, h: 842 }
  ]);
  check('找重複頁', dups.length === 1 && dups[0].pages.join(',') === '0,2');

  const sess = V6.sessionSerialize('測試', [
    { name: 'a.pdf', path: '/tmp/a.pdf', page: 5, scale: 1.5 },
    { name: '無路徑', path: null, page: 0, scale: 1 }
  ], 0);
  const sessBack = V6.sessionValidate(JSON.parse(JSON.stringify(sess)));
  check('工作階段往返', sessBack.docs.length === 1 && sessBack.docs[0].page === 5 && sessBack.docs[0].scale === 1.5);
  check('工作階段壞資料', V6.sessionValidate({ docs: 'x' }) === null);

  const summary = V6.annotSummary([
    { anns: [{ type: 'note', text: '注意電池', author: 'wang' }, { type: 'highlight', text: '重點' }] },
    { anns: [{ type: 'note', text: '第二則' }] }
  ], { note: '便利貼', highlight: '螢光筆' }, '手冊.pdf');
  check('註解摘要', summary.rows.length === 3 && summary.text.includes('便利貼：2 則') && summary.html.includes('注意電池'));

  // 匯出端：書籤縮放/網址動作、正規化、邊距
  const src = await L.PDFDocument.create();
  const f = await src.embedFont(L.StandardFonts.Helvetica);
  const p1 = src.addPage([400, 600]);
  p1.drawText('Page one', { x: 40, y: 520, size: 16, font: f });
  const p2 = src.addPage([612, 792]);
  p2.drawText('Page two', { x: 40, y: 700, size: 16, font: f });
  const srcBytes = await src.save();
  const fontBytes = fs.readFileSync(path.join(__dirname, '../assets/NotoSansTC-Regular.otf'));
  const out = await ExportCore.buildPdf({
    PDFLib: L, fontkit, fontBytes, sources: [srcBytes],
    pages: [
      { src: 0, srcIndex: 0, blank: false, rot: 0, anns: [], targetSize: { w: 595, h: 842 } },
      { src: 0, srcIndex: 1, blank: false, rot: 0, anns: [], margins: { left: 28, right: 28, top: 28, bottom: 28 } }
    ],
    formValues: {}, metadata: {}, flattenForms: true,
    bookmarks: [
      { title: '第一章', page: 0, depth: 0, zoom: 1.5 },
      { title: '官方網站', page: 1, depth: 0, actionUrl: 'https://example.com' }
    ]
  });
  const d2 = await L.PDFDocument.load(out);
  const s1 = d2.getPage(0).getSize();
  check('正規化尺寸寫入', Math.round(s1.width) === 595 && Math.round(s1.height) === 842, JSON.stringify(s1));
  const crop = d2.getPage(1).getCropBox();
  check('邊距 CropBox 寫入', Math.round(crop.x) === 28 && Math.round(crop.width) === 612 - 56, JSON.stringify(crop));
  const outlines = d2.catalog.lookup(L.PDFName.of('Outlines'));
  const firstRef = outlines.get(L.PDFName.of('First'));
  const first = d2.context.lookup(firstRef);
  const dest = first.get(L.PDFName.of('Dest'));
  const destArr = d2.context.lookup(dest);
  const zoomVal = destArr.get(4);
  check('書籤目的地縮放寫入', zoomVal && Math.abs(parseFloat(zoomVal.toString()) - 1.5) < 0.01,
    zoomVal && zoomVal.toString());
  const second = d2.context.lookup(first.get(L.PDFName.of('Next')));
  const action = d2.context.lookup(second.get(L.PDFName.of('A')));
  check('書籤網址動作寫入', !!action && action.get(L.PDFName.of('URI')).toString().includes('example.com'),
    action && action.get(L.PDFName.of('URI')).toString());
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const outline = await doc.getOutline();
  check('大綱可讀回', outline && outline.length === 2 && outline[0].title === '第一章',
    outline && outline.map(o => o.title).join(','));

  console.log('\nv6 測試結果：' + pass + '/' + (pass + fail) + ' 通過');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
