/* v8 測試：偏好設定分類/合併、動作編輯器步驟/序列化/執行、巨集變數、
   多文件搜尋、內容物件樹、向量形狀底層改寫（刪除/改色/移動/改點，
   存檔重開驗證）、條碼/圖片欄位、批次動作（浮水印變數/頁碼/文件資訊）。 */
const L = require('@cantoo/pdf-lib');
const fontkit = require('@cantoo/fontkit');
const fs = require('fs');
const path = require('path');
const V8 = require('../src/v8-core.js');
const ExportCore = require('../src/export-core.js');
const Engine = require('../src/engine.js');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name + (detail ? ' — ' + detail : '')); }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
function pageContent(doc, pageIdx) {
  const page = doc.getPage(pageIdx);
  const contents = page.node.Contents();
  const streams = [];
  const collect = (obj) => {
    const looked = doc.context.lookup(obj);
    if (!looked) return;
    if (looked instanceof L.PDFArray) {
      for (let i = 0; i < looked.size(); i++) collect(looked.get(i));
    } else if (looked instanceof L.PDFRawStream) {
      const bytes = L.decodePDFRawStream(looked).decode();
      streams.push(Buffer.from(bytes).toString('latin1'));
    }
  };
  collect(contents);
  return streams.join('\n');
}

(async () => {
  /* ---- 偏好設定 ---- */
  check('偏好 37 類（含 v10 AI）', V8.PREF_CATEGORIES.length === 37, String(V8.PREF_CATEGORIES.length));
  check('偏好有設定類別 >= 30', V8.prefCategoriesWithSettings() >= 30,
    String(V8.prefCategoriesWithSettings()));
  const totalSettings = V8.PREF_CATEGORIES.reduce((n, c) => n + c.settings.length, 0);
  check('偏好設定項 >= 60', totalSettings >= 60, String(totalSettings));
  const merged = V8.mergePrefs({ author: 'wang', dark: true, unknownOld: 1 });
  check('偏好合併保留舊值', merged.author === 'wang' && merged.dark === true && merged.unknownOld === 1);
  check('偏好合併補預設', merged.defaultZoom === 0 /* 0=符合寬度 (#9 接線後預設) */ && merged.backupOnOverwrite === true);
  check('偏好空類別誠實標記',
    V8.PREF_CATEGORIES.filter(c => !c.settings.length).every(c => !!c.note));

  /* ---- 巨集變數 ---- */
  const expanded = V8.expandMacroVars('{basename} {date} 第{page}/{total}頁 {author} {未知}',
    { fileName: '手冊.pdf', page: 3, total: 9, author: 'wang',
      now: new Date(2026, 11, 23, 10, 5) });
  check('巨集變數展開', expanded === '手冊 2026-12-23 第3/9頁 wang {未知}', expanded);

  /* ---- 動作編輯器 ---- */
  const action = { name: '測試動作', steps: [
    { type: 'watermark', options: { text: '機密 {date}' } },
    { type: 'pagenumbers', options: {} },
    { type: 'gotoPage', options: { page: '2' } }
  ] };
  check('動作驗證通過', V8.validateAction(action) === '');
  check('動作驗證擋空步驟', V8.validateAction({ name: 'x', steps: [] }) !== '');
  check('動作驗證擋未知類型',
    V8.validateAction({ name: 'x', steps: [{ type: 'nope' }] }) !== '');
  const round = V8.parseAction(V8.serializeAction(action));
  check('動作序列化往返', round.name === '測試動作' && round.steps.length === 3);
  const order = [];
  const results = await V8.runActionSteps(action, {
    watermark: async () => { order.push('wm'); },
    pagenumbers: async () => { order.push('pn'); },
    gotoPage: async () => { order.push('go'); }
  }, {});
  check('動作依序執行', order.join(',') === 'wm,pn,go' && results.every(r => r.ok));
  const failed = await V8.runActionSteps(action, {
    watermark: async () => { throw new Error('boom'); }
  }, {});
  check('動作失敗即停', failed.length === 1 && !failed[0].ok);

  /* ---- 多文件搜尋 ---- */
  const hits = V8.searchInPages(['Skydio X10 手冊', 'x10 飛行 SKYDIO'], 'skydio', {});
  check('多文件搜尋不分大小寫', hits.length === 2, String(hits.length));
  check('多文件搜尋全字',
    V8.searchInPages(['X10D X10'], 'X10', { wholeWord: true }).length === 1);
  check('多文件搜尋正則',
    V8.searchInPages(['第 12 頁 第 3 頁'], '第 \\d+ 頁', { regex: true }).length === 2);
  check('多文件搜尋正則錯誤',
    V8.searchInPages(['x'], '(', { regex: true })[0].error !== undefined);

  /* ---- 向量解析/改寫（核心） ---- */
  const content =
    '1 0 0 RG 2 w 100 100 m 300 100 l S\n' +
    '0 0 1 rg 50 50 80 60 re f\n' +
    '0 1 0 RG 400 400 m 450 500 550 500 600 400 c S\n' +
    'BT (Hello) Tj ET /Im1 Do';
  const shapes = V8.parseVectorPaths(content);
  check('向量解析 3 形狀', shapes.length === 3, shapes.map(s => s.kind).join(','));
  check('向量分類 line/rect/curve',
    shapes[0].kind === 'line' && shapes[1].kind === 'rect' && shapes[2].kind === 'curve');
  const rw = V8.rewriteVectorShapes(content, [
    { index: 0, stroke: '#00ff00', lineWidth: 5, dx: 10, dy: -5 },
    { index: 1, delete: true }
  ]);
  const after = V8.parseVectorPaths(rw.content);
  check('向量改寫 applied=2', rw.applied === 2);
  check('向量刪除後剩 2', after.length === 2, String(after.length));
  check('向量改色生效', after[0].stroke[1] === 1 && after[0].stroke[0] === 0);
  check('向量線寬生效', after[0].lineWidth === 5);
  check('向量移動生效', after[0].bbox[0] === 110 && after[0].bbox[1] === 95,
    JSON.stringify(after[0].bbox));
  check('向量改寫保留文字/圖片運算子',
    rw.content.includes('(Hello) Tj') && rw.content.includes('/Im1 Do'));
  const rwPts = V8.rewriteVectorShapes(content, [
    { index: 0, points: [[120, 130], [320, 140]] }
  ]);
  const ptsAfter = V8.parseVectorPaths(rwPts.content);
  check('向量改端點生效',
    ptsAfter[0].segments[0].pts[0][0] === 120 && ptsAfter[0].segments[1].pts[0][1] === 140);
  const tree = V8.buildContentTree(content);
  check('內容物件樹', tree.textOps === 1 && tree.images.length === 1 &&
    tree.shapes.length === 3);

  /* ---- 存檔重開：向量編輯寫入輸出 PDF ---- */
  const fontBytes = fs.readFileSync(path.join(__dirname, '..', 'assets', 'NotoSansTC-Regular.otf'));
  const src = await L.PDFDocument.create();
  const sp = src.addPage([595, 842]);
  sp.drawLine({ start: { x: 100, y: 700 }, end: { x: 300, y: 700 },
    thickness: 2, color: L.rgb(1, 0, 0) });
  sp.drawRectangle({ x: 50, y: 500, width: 80, height: 60, color: L.rgb(0, 0, 1) });
  sp.drawText('VectorTest', { x: 72, y: 760, size: 14 });
  const srcBytes = await src.save();
  const srcDoc = await L.PDFDocument.load(srcBytes);
  const srcShapes = V8.parseVectorPaths(pageContent(srcDoc, 0));
  check('來源 PDF 向量形狀 >= 2', srcShapes.length >= 2,
    srcShapes.map(s => s.kind).join(','));
  const outBytes = await ExportCore.buildPdf({
    PDFLib: L, fontkit, fontBytes,
    sources: [srcBytes], sourceFields: [[]],
    pages: [{ src: 0, srcIndex: 0, w: 595, h: 842, anns: [],
      vectorEdits: [
        { index: 0, stroke: '#00aa00', dx: 20 },
        { index: 1, delete: true }
      ] }],
    formValues: {}, metadata: {}, flattenForms: true
  });
  const outDoc = await L.PDFDocument.load(outBytes);
  const outShapes = V8.parseVectorPaths(pageContent(outDoc, 0));
  check('存檔重開向量刪除生效', outShapes.length === srcShapes.length - 1,
    srcShapes.length + ' -> ' + outShapes.length);
  check('存檔重開向量改色/移動生效',
    outShapes.length >= 1 && Math.abs(outShapes[0].stroke[1] - 170 / 255) < 0.02 &&
    outShapes[0].bbox[0] === srcShapes[0].bbox[0] + 20,
    JSON.stringify(outShapes[0] && [outShapes[0].stroke, outShapes[0].bbox]));

  /* ---- 條碼/圖片欄位存檔重開 ---- */
  const fdoc = await L.PDFDocument.create();
  fdoc.registerFontkit(fontkit);
  const fpage = fdoc.addPage([595, 842]);
  const ffont = await fdoc.embedFont(fontBytes, { subset: true });
  // 1x1 PNG
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const created = ExportCore.createFormFields(fdoc, L, ffont, [
    { name: '條碼欄位', fieldType: 'barcode', barcodeFormat: 'code128',
      defaultValue: 'ABC123456', x: 72, y: 700, w: 220, h: 56, page: 0 },
    { name: '圖片欄位', fieldType: 'image', x: 72, y: 520, w: 180, h: 140, page: 0 }
  ], {});
  check('條碼/圖片欄位建立', created.length === 2, created.join(','));
  const fBytes = await fdoc.save();
  const fDoc2 = await L.PDFDocument.load(fBytes);
  const fieldNames = fDoc2.getForm().getFields().map(f => f.getName());
  check('欄位存檔重開存在',
    fieldNames.includes('條碼欄位') && fieldNames.includes('圖片欄位'),
    fieldNames.join(','));
  const bcField = fDoc2.getForm().getTextField('條碼欄位');
  check('條碼欄位值保留', bcField.getText() === 'ABC123456', bcField.getText());
  const fContent = pageContent(fDoc2, 0);
  const fShapes = V8.parseVectorPaths(fContent);
  check('條碼外觀繪入頁面（黑條矩形）', fShapes.length > 10, String(fShapes.length));

  /* 圖片欄位經 buildPdf 繪入圖片 */
  const imgOut = await ExportCore.buildPdf({
    PDFLib: L, fontkit, fontBytes,
    sources: [srcBytes], sourceFields: [[]],
    pages: [{ src: 0, srcIndex: 0, w: 595, h: 842, anns: [
      { type: 'formfield', fieldType: 'image', name: '照片',
        dataUrl: 'data:image/png;base64,' + pngB64, x: 72, y: 300, w: 120, h: 90 },
      { type: 'formfield', fieldType: 'barcode', name: '編號',
        barcodeFormat: 'qr', defaultValue: 'https://example.com',
        x: 72, y: 150, w: 100, h: 100 }
    ] }],
    formValues: {}, metadata: {}, flattenForms: false
  });
  const imgDoc = await L.PDFDocument.load(imgOut);
  const imgNames = imgDoc.getForm().getFields().map(f => f.getName());
  check('buildPdf 圖片/QR 欄位', imgNames.includes('照片') && imgNames.includes('編號'),
    imgNames.join(','));

  /* ---- 批次動作：浮水印變數 + 頁碼 + 文件資訊 ---- */
  let batchBytes = srcBytes;
  batchBytes = await ExportCore.batchTransform({
    PDFLib: L, fontkit, fontBytes, bytes: batchBytes, fileName: '報告.pdf',
    author: 'wang', watermark: { text: '機密 {basename}', opacity: 0.2, rotation: 45 }
  });
  batchBytes = await ExportCore.batchTransform({
    PDFLib: L, fontkit, fontBytes, bytes: batchBytes, fileName: '報告.pdf',
    headerFooter: { footerCenter: '第 {page} 頁 / 共 {total} 頁' },
    metadata: { title: '{basename}-定稿', author: 'wang' }
  });
  const batchDoc = await L.PDFDocument.load(batchBytes);
  check('批次動作文件資訊變數', batchDoc.getTitle() === '報告-定稿' &&
    batchDoc.getAuthor() === 'wang', batchDoc.getTitle());
  check('批次動作頁數不變', batchDoc.getPageCount() === 1);

  /* ---- Engine Rust fallback 介面 ---- */
  const eng = await Engine.rewriteVectorShapesAsync(content, [{ index: 1, delete: true }]);
  check('Engine 向量改寫 fallback', eng.applied === 1 && eng.backend === 'js');

  console.log('\nv8-test: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
