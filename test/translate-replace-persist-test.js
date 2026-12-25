/* #151 翻譯取代存檔重開中英疊字＋譯文歪斜回歸測試。
   手冊類 PDF 的原文運算子常把原點放在欄位起點、字串前塞一串空白
   定位（字形在譯文框內、原點在框外），舊判定只看原點刪不到，
   又只要刪到框內任一運算子就當全刪成功而不畫遮蓋，存檔重開
   中文與英文重疊；譯文繼承斜體時存檔以 12° 剪切模擬、中文歪斜。
   本測試以目錄（點線/頁碼）＋警告框＋多頁＋表單 XObject 頁尾
   樣式重現，存檔後以 pdf.js 重開擷取驗證底層結果。 */
const L = require('@cantoo/pdf-lib');
const fontkit = require('@cantoo/fontkit');
const fs = require('fs');
const path = require('path');
const ExportCore = require('../src/export-core.js');
const ContentRewrite = require('../src/content-rewrite.js');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name + (detail ? ' — ' + detail : '')); }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

/* ---- 單元：墨跡範圍判定 ---- */
(function unit() {
  // 原點 x=144、12 個前置空白後字形約 x=177（手冊目錄實例）
  const toc = 'BT /F1 1 Tf 0 TL 11 0 0 11 144 688.7 Tm ( ) Tj T* ' +
    '[(            Sa)3.9 (f)1.2 (e)8.2 (t)-8.7 (y)7 ( G)-3.6 (u)2.1 (i)5.5 (d)0.7 (el)2 (i)2.6 (ne)6.8 (s)] TJ ET';
  const rw = ContentRewrite.rewriteContent(toc,
    { eraseRects: [{ x: 176, y: 686, w: 90, h: 14 }] });
  check('#151 前置空白定位的原文可刪（原點在框外）',
    !rw.content.includes('Sa') && rw.remainingPerRect[0] === 0, rw.content);

  // 長行只有一小段被譯：不得刪整行，記 remaining 交遮蓋處理
  const long = 'BT /F1 11 Tf 1 0 0 1 72 620 Tm ' +
    '(Left column phrase and right column phrase stays) Tj ET';
  const rw2 = ContentRewrite.rewriteContent(long,
    { eraseRects: [{ x: 71, y: 617, w: 90, h: 14 }] });
  check('#151 長行局部重疊不刪整行且記殘留',
    rw2.content.includes('right column') && rw2.remainingPerRect[0] === 1,
    JSON.stringify(rw2.remainingPerRect));

  // 同行第二個運算子原點須含前進量：只擦 World、不擦 Hello
  const adv = 'BT /F1 12 Tf 1 0 0 1 100 700 Tm (Hello ) Tj (World) Tj ET';
  const rw3 = ContentRewrite.rewriteContent(adv,
    { eraseRects: [{ x: 128, y: 697, w: 70, h: 16 }] });
  check('#151 同行運算子前進量正確（只擦後段）',
    rw3.content.includes('Hello') && !rw3.content.includes('World'),
    rw3.content);
})();

function ann(x, y, w, h, text, size, extra) {
  return Object.assign({ type: 'textblock', x, y, w, h, text,
    size: size || 11, color: '#000000', align: 'left',
    lineHeight: 1.35, lineSpacing: 1.35, bold: false, italic: false,
    fontFamily: 'sans', cover: true, bg: '#ffffff',
    preserveBackground: true,
    coverRects: [{ x: x - 0.5, y: y - 1, w: w + 1, h: h + 2 }],
    eraseRect: { x: x - 1, y: y - 1, w: w + 2, h: h + 2 },
    translatedByAgent: true }, extra || {});
}

async function makeSource() {
  const doc = await L.PDFDocument.create();
  const font = await doc.embedFont(L.StandardFonts.Helvetica);
  const pages = [doc.addPage([612, 792]), doc.addPage([612, 792]),
    doc.addPage([612, 792])];
  pages.forEach(p => p.drawText('x', { x: 0, y: 0, size: 1, font }));
  const fontDict = pages[0].node.Resources().lookup(L.PDFName.of('Font'));
  const [fontName, fontRef] = fontDict.entries()[0];
  const F = fontName.toString(); // 如 /Helvetica-123456
  const setContent = (page, content) => {
    page.node.set(L.PDFName.of('Contents'),
      doc.context.register(doc.context.flateStream(content)));
  };
  // 第 1 頁：目錄（標題/章/子節前置空白/點線/頁碼）＋警告框
  setContent(pages[0], [
    `BT ${F} 1 Tf 24 0 0 24 36 736.8 Tm [(C)-2 (o)-5.8 (nt)12.9 (e)-7.4 (nt)-5 (s)] TJ ET`,
    `BT ${F} 1 Tf 16 0 0 16 144 707.2 Tm [(F)16.4 (ly)-0.8 (in)-1.5 (g)-1 ( S)-3.4 (a)1 (f)-1.7 (e)-2.7 (ly)] TJ ET`,
    `BT ${F} 1 Tf 0 TL 11 0 0 11 144 688.7 Tm ( ) Tj T* [(            Sa)3.9 (f)1.2 (e)8.2 (t)-8.7 (y)7 ( G)-3.6 (u)2.1 (i)5.5 (d)0.7 (el)2 (i)2.6 (ne)6.8 (s)] TJ ET`,
    `BT ${F} 1 Tf 11 0 0 11 267.5 688.7 Tm (...................................................................) Tj ET`,
    `BT ${F} 1 Tf 11 0 0 11 459.6 688.7 Tm (4) Tj ET`,
    '1 0.95 0.88 rg 50 600 420 40 re f',
    '0.95 0.55 0.1 RG 1.5 w 50 600 420 40 re S',
    `BT ${F} 1 Tf 0 0 0 rg 11 0 0 11 60 622 Tm [(            Wa)2 (rning: read the safety guide before flight.)] TJ ET`,
    `BT ${F} 1 Tf 11 0 0 11 60 560 Tm (Keep this English line) Tj ET`
  ].join('\n'));
  // 第 2 頁：段落（TJ 碎片＋Td 第二行前置空白）＋長行局部翻譯
  setContent(pages[1], [
    `BT ${F} 1 Tf 12 0 0 12 72 700 Tm [(Charging)5 ( the)3 ( controller)2] TJ 0 -1.4 Td [(            takes)2 ( about)2 ( two)2 ( hours.)] TJ ET`,
    `BT ${F} 1 Tf 11 0 0 11 72 620 Tm (Left column phrase and right column phrase stays) Tj ET`
  ].join('\n'));
  // 第 3 頁：正文＋表單 XObject 頁尾（多頁共享型式，刪不到須遮蓋）
  const form = doc.context.flateStream(
    `BT ${F} 1 Tf 9 0 0 9 54 37.8 Tm (Skydio Enterprise Controller - Operator Manual) Tj ET`);
  form.dict.set(L.PDFName.of('Type'), L.PDFName.of('XObject'));
  form.dict.set(L.PDFName.of('Subtype'), L.PDFName.of('Form'));
  form.dict.set(L.PDFName.of('BBox'), doc.context.obj([0, 0, 612, 792]));
  form.dict.set(L.PDFName.of('Resources'),
    doc.context.obj({ Font: { [fontName.toString().slice(1)]: fontRef } }));
  const formRef = doc.context.register(form);
  const xo = pages[2].node.Resources().lookup(L.PDFName.of('XObject'));
  if (xo && xo.set) xo.set(L.PDFName.of('Fm0'), formRef);
  else pages[2].node.Resources().set(L.PDFName.of('XObject'),
    doc.context.obj({ Fm0: formRef }));
  setContent(pages[2], [
    `BT ${F} 1 Tf 13 0 0 13 72 700 Tm (Updating the controller firmware) Tj ET`,
    '/Fm0 Do'
  ].join('\n'));
  return doc.save();
}

(async () => {
  const srcBytes = await makeSource();
  const fontBytes = fs.readFileSync(
    path.join(__dirname, '../assets/NotoSansTC-Regular.otf'));
  const warnings = [];
  const out = await ExportCore.buildPdf({
    PDFLib: L, fontkit, fontBytes, sources: [srcBytes],
    pages: [
      { src: 0, srcIndex: 0, anns: [
        ann(36, 730.8, 120, 30, '目錄', 24, { bold: true }),
        ann(144, 703.2, 160, 20, '安全飛行', 16, { bold: true }),
        ann(177, 686, 88, 14, '安全指南', 11),
        // 警告框：取樣底色＋繼承斜體（舊資料/其他路徑）也不得歪斜
        ann(97, 619, 300, 14, '警告：飛行前請閱讀安全指南。', 11,
          { bg: '#fff2e0', italic: true })
      ] },
      { src: 0, srcIndex: 1, anns: [
        ann(72, 680, 400, 36, '為控制器充電大約需要兩小時。', 12),
        ann(72, 617, 90, 14, '左欄譯文', 11)
      ] },
      { src: 0, srcIndex: 2, anns: [
        ann(72, 697, 320, 16, '更新控制器韌體', 13),
        ann(54, 35, 300, 12, '企業控制器操作手冊', 9)
      ] }
    ],
    onWarning: m => warnings.push(m)
  });

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const texts = [];
  for (let i = 1; i <= 3; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    texts.push(tc.items.map(it => it.str).join(' '));
  }
  check('#151 目錄頁存檔重開只見譯文（原文真移除）',
    texts[0].includes('目錄') && texts[0].includes('安全飛行') &&
    texts[0].includes('安全指南') &&
    !texts[0].includes('Contents') && !texts[0].includes('Flying') &&
    !texts[0].includes('Safety') && !texts[0].includes('Guidelines'),
    texts[0].slice(0, 160));
  check('#151 目錄點線與頁碼保留',
    texts[0].includes('....') && /(^|\s)4(\s|$)/.test(texts[0]),
    texts[0].slice(0, 160));
  check('#151 警告框譯文在、原文移除、未譯行保留',
    texts[0].includes('警告') && !texts[0].includes('Warning') &&
    texts[0].includes('Keep this English line'), texts[0].slice(0, 200));
  check('#151 第二頁段落原文移除（TJ 碎片＋前置空白行）',
    texts[1].includes('充電') && !texts[1].includes('Charging') &&
    !texts[1].includes('takes') && !texts[1].includes('hours'),
    texts[1].slice(0, 160));
  check('#151 長行局部翻譯不刪鄰欄原文',
    texts[1].includes('左欄譯文') &&
    texts[1].includes('right column phrase stays'),
    texts[1].slice(0, 160));
  check('#151 第三頁正文原文移除',
    texts[2].includes('更新控制器韌體') &&
    !texts[2].includes('Updating'), texts[2].slice(0, 160));

  /* 底層檢查：警告框底色矩形仍在、譯文無剪切矩陣（不歪斜）、
     表單頁尾與長行局部翻譯有遮蓋矩形持久寫入內容串流。 */
  const d2 = await L.PDFDocument.load(out);
  const streamTexts = [];
  for (let i = 0; i < 3; i++) {
    const c = d2.getPage(i).node.Contents();
    const refs = c.asArray ? c.asArray() : [c];
    streamTexts.push(refs.map(r => Buffer.from(
      L.decodePDFRawStream(d2.context.lookup(r)).decode())
      .toString('latin1')).join('\n'));
  }
  check('#151 警告框底色/框線保留（未被白底蓋掉）',
    streamTexts[0].includes('50 600 420 40 re'));
  check('#151 譯文字形不歪斜（無剪切 Tm）',
    !streamTexts.some(t => /1 0\.\d+ 0 1 [-\d.]+ [-\d.]+ Tm/.test(t)),
    streamTexts.map(t => (t.match(/1 0\.\d+ 0 1 [-\d.]+ [-\d.]+ Tm/g) || [])
      .join(',')).join('|'));
  // pdf-lib drawRectangle 寫法：q 1 0 0 1 x (y+h) cm ... w h l h f Q
  const coverPath = (t, x, yTop, w, h) => new RegExp(
    '1 0 0 1 ' + x + ' ' + yTop + ' cm[\\s\\S]{0,200}?' +
    w + ' ' + h + ' l[\\s\\S]{0,40}?\\nh\\nf').test(t);
  check('#151 長行局部翻譯遮蓋持久寫入',
    coverPath(streamTexts[1], '71\\.5', '632', '91', '16'),
    streamTexts[1].slice(-600));
  check('#151 表單 XObject 頁尾遮蓋持久寫入（其他閱讀器只見譯文）',
    coverPath(streamTexts[2], '53\\.5', '48', '301', '14'),
    streamTexts[2].slice(-600));
  check('#151 部分移除有警告（不假裝全刪成功）',
    warnings.length >= 2, warnings.join('|'));

  console.log('\n翻譯取代持久化測試結果：' + pass + '/' + (pass + fail) + ' 通過');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
