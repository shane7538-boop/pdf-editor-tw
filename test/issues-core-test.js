/* Issues #1-#10 core 驗證：ViewerPreferences/富文字/密碼政策/文章串/條碼外加
   CSP 受限腳本、設定匯入清理。PDF 寫入皆存檔重開驗證底層。 */
const assert = require('assert');
const PDFLib = require('@cantoo/pdf-lib');
const Core3 = require('../src/core3.js');
const V8 = require('../src/v8-core.js');
const ExportCore = require('../src/export-core.js');
let n = 0;
function ok(name, cond) { assert(cond, name); n++; console.log('PASS', name); }
(async () => {
  const doc = await PDFLib.PDFDocument.create();
  doc.addPage([595, 842]); doc.addPage([595, 842]); doc.addPage([595, 842]);
  const base = await doc.save();

  // #1 ViewerPreferences 存檔重開
  const vpBytes = await Core3.setViewerPreferences({ PDFLib, bytes: base, prefs: {
    PageMode: 'UseOutlines', PageLayout: 'TwoPageLeft', HideToolbar: true,
    CenterWindow: true, DisplayDocTitle: true, openPage: 2, zoom: 125 } });
  const vp = await Core3.getViewerPreferences({ PDFLib, bytes: vpBytes });
  ok('#1 PageMode', vp.PageMode === 'UseOutlines');
  ok('#1 PageLayout', vp.PageLayout === 'TwoPageLeft');
  ok('#1 HideToolbar', vp.HideToolbar === true);
  ok('#1 CenterWindow+DisplayDocTitle', vp.CenterWindow && vp.DisplayDocTitle);
  const vpDoc = await PDFLib.PDFDocument.load(vpBytes);
  ok('#1 OpenAction 存在', !!vpDoc.catalog.get(PDFLib.PDFName.of('OpenAction')));

  // #4 文章串存檔重開
  const at = await Core3.addArticleThreads({ PDFLib, bytes: base,
    threads: [{ title: '主線', author: 'wang' }] });
  const threads = await Core3.parseArticleThreads({ PDFLib, bytes: at.bytes });
  ok('#4 文章串數量', threads.length === 1 && threads[0].title === '主線');
  ok('#4 beads 串連 3 頁', threads[0].beads.length === 3 &&
    threads[0].beads.map(b => b.page).join(',') === '0,1,2');

  // #2 富文字便利貼：buildPdf 後重開找 FreeText /RC
  const fs = require('fs'); const path = require('path');
  const fontBytes = fs.readFileSync(path.join(__dirname, '..', 'assets', 'NotoSansTC-Regular.otf'));
  const out = await ExportCore.buildPdf({ PDFLib, fontkit: require('@cantoo/fontkit'), fontBytes,
    sources: [base], metadata: { title: 't' },
    pages: [{ src: 0, srcIndex: 0, w: 595, h: 842, rot: 0, anns: [
      { type: 'note', text: '重要備註', x: 72, y: 650, w: 175, h: 100, size: 14,
        color: '#d9b310', richText: { bold: true, italic: true, color: '#c62828', size: 14 } }] }],
    formValues: {}, extras: {} });
  const reopened = await PDFLib.PDFDocument.load(out.bytes || out);
  const annots = reopened.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'));
  let rcFound = false;
  if (annots) for (const ref of annots.asArray()) {
    const a = reopened.context.lookup(ref);
    const rc = a.get(PDFLib.PDFName.of('RC'));
    if (rc) { const t = reopened.context.lookup(rc).decodeText(); if (t.includes('<b>') && t.includes('<i>') && t.includes('重要備註')) rcFound = true; }
  }
  ok('#2 FreeText /RC 富文字寫入', rcFound);

  // #2 富文字注入防護：惡意 size/color/text 不得進 /RC XHTML
  const evil = await ExportCore.buildPdf({ PDFLib, fontkit: require('@cantoo/fontkit'), fontBytes,
    sources: [base], metadata: { title: 't' },
    pages: [{ src: 0, srcIndex: 0, w: 595, h: 842, rot: 0, anns: [
      { type: 'note', text: '"><script>alert(1)</script>', x: 72, y: 650, w: 175, h: 100, size: 14,
        color: '#d9b310', richText: { bold: false, italic: false,
          color: 'red"/><script>alert(2)</script>', size: '12pt"/><script>alert(3)</script>' } }] }],
    formValues: {}, extras: {} });
  const evilDoc = await PDFLib.PDFDocument.load(evil.bytes || evil);
  const evilAnnots = evilDoc.getPage(0).node.lookup(PDFLib.PDFName.of('Annots'));
  let evilRc = '';
  if (evilAnnots) for (const ref of evilAnnots.asArray()) {
    const rc = evilDoc.context.lookup(ref).get(PDFLib.PDFName.of('RC'));
    if (rc) evilRc = evilDoc.context.lookup(rc).decodeText();
  }
  ok('#2 富文字注入被擋', !!evilRc && !evilRc.includes('<script>') &&
    evilRc.includes('font-size:12pt;color:#333333') && evilRc.includes('&lt;script&gt;'));

  // #3 密碼政策
  ok('#3 basic 拒短密碼', !V8.validatePasswordPolicy('abc1', 'basic').ok);
  ok('#3 basic 接受', V8.validatePasswordPolicy('abcd1234', 'basic').ok);
  ok('#3 strong 拒無符號', !V8.validatePasswordPolicy('Abcdefgh1234', 'strong').ok);
  ok('#3 strong 接受', V8.validatePasswordPolicy('Abcdefgh123!', 'strong').ok);
  ok('#3 none 放行', V8.validatePasswordPolicy('x', 'none').ok);

  // CSP 受限腳本/計算機
  ok('計算機運算式', V8.evalArithmetic('(1200+350)*1.05') === 1627.5);
  ok('JS 主控台子集', V8.evalDocScript('console.log("頁數：" + doc.numPages)',
    { numPages: 3, page: 1, title: '' })[0] === '頁數：3');
  let threw = false;
  try { V8.evalDocScript('process.exit()', { numPages: 1, page: 1 }); } catch (e) { threw = true; }
  ok('JS 主控台拒任意程式碼', threw);

  // 設定匯入清理
  const clean = V8.sanitizeImportedPrefs(
    { llamaServerPath: 'evil.exe', llmApiKey: 'x', dark: true },
    { llamaServerPath: 'C:/llama-server.exe', llmApiKey: 'mine' });
  ok('匯入設定剔除路徑/金鑰', clean.dark === true &&
    clean.llamaServerPath === 'C:/llama-server.exe' && clean.llmApiKey === 'mine');

  console.log('issues-core-test:', n, 'passed');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
