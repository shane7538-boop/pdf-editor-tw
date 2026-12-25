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

  /* ---- 審查 B1：部分刪除同行倖存文字不位移 ---- */
  const origins = s => ContentRewrite.parseOps(s)
    .filter(o => o.origin).map(o => o.origin.map(v => Math.round(v * 100) / 100));
  const line = 'BT /F1 12 Tf 14 TL 1 0 0 1 100 700 Tm ' +
    '(Hello ) Tj (World ) Tj (Again) Tj T* (Next) Tj ET';
  const before = origins(line);
  const eraseFront = ContentRewrite.rewriteContent(line,
    { eraseRects: [{ x: 99, y: 697, w: 29, h: 16 }] });
  check('B1 擦前段後段與下一行位置不變',
    !eraseFront.content.includes('Hello') &&
    JSON.stringify(origins(eraseFront.content).slice(1)) ===
      JSON.stringify(before.slice(1)),
    eraseFront.content + ' ' + JSON.stringify(origins(eraseFront.content)));
  const eraseMid = ContentRewrite.rewriteContent(line,
    { eraseRects: [{ x: 129, y: 697, w: 34, h: 16 }] });
  check('B1 擦中段前後段與下一行位置不變',
    !eraseMid.content.includes('World') &&
    eraseMid.content.includes('Hello') &&
    JSON.stringify(origins(eraseMid.content).filter((o, i) => i !== 1)) ===
      JSON.stringify(before.filter((o, i) => i !== 1)),
    eraseMid.content + ' ' + JSON.stringify(origins(eraseMid.content)));

  // ' 運算子：刪除須保留換行，下一行不位移
  const quote = "BT /F1 12 Tf 14 TL 1 0 0 1 100 700 Tm " +
    "(First) Tj (Second) ' (Third) ' ET";
  const qBefore = origins(quote);
  const qRw = ContentRewrite.rewriteContent(quote,
    { eraseRects: [{ x: 99, y: 683, w: 60, h: 16 }] });
  check("B1 刪 ' 運算子保留換行、後行不位移",
    !qRw.content.includes('Second') &&
    JSON.stringify(origins(qRw.content).slice(1)) ===
      JSON.stringify(qBefore.slice(1)),
    qRw.content + ' ' + JSON.stringify(origins(qRw.content)));

  // " 運算子：刪除須保留換行與 Tw/Tc 設定，後段位置不變
  const dquote = 'BT /F1 12 Tf 14 TL 1 0 0 1 100 700 Tm ' +
    '(First) Tj 2 3 (Second) " (Third) Tj ET';
  const dBefore = origins(dquote);
  const dRw = ContentRewrite.rewriteContent(dquote,
    { eraseRects: [{ x: 99, y: 683, w: 80, h: 16 }] });
  check('B1 刪 " 運算子保留換行與 Tw/Tc、後段不位移',
    !dRw.content.includes('Second') && dRw.content.includes('2 Tw 3 Tc') &&
    JSON.stringify(origins(dRw.content).slice(1)) ===
      JSON.stringify(dBefore.slice(1)),
    dRw.content + ' ' + JSON.stringify(origins(dRw.content)));

  /* ---- 審查 B3：q/Q 快照還原文字狀態 ---- */
  const stateful = '14 TL /F1 12 Tf q 20 Tc 10 Tw 200 Tz 5 Ts 30 TL ' +
    '/F1 30 Tf BT 1 0 0 1 0 0 Tm (Wide) Tj ET Q ' +
    'BT 1 0 0 1 100 700 Tm (Hello World) Tj T* (Next) Tj ET';
  const stOps = ContentRewrite.parseOps(stateful).filter(o => o.textBbox);
  check('B3 Q 還原 Tc/Tw/Tz/Ts/字級/leading',
    stOps[1].effSize === 12 &&
    Math.abs(stOps[1].textBbox.w - 60.67) < 0.1 &&
    Math.abs(stOps[1].textBbox.y - 696.4) < 0.1 &&
    Math.abs(stOps[2].origin[1] - 686) < 0.01,
    JSON.stringify(stOps.map(o => [o.effSize, o.textBbox, o.origin])));

  /* ---- 審查 B4：刪除門檻收緊，框外鄰欄不刪 ---- */
  const neighbor = 'BT /F1 11 Tf 1 0 0 1 72 620 Tm ' +
    '(Left column phrase and right column phrase stays) Tj ET';
  // 墨跡約 57% 在框內（舊門檻五成會刪）
  const nb1 = ContentRewrite.rewriteContent(neighbor,
    { eraseRects: [{ x: 71, y: 617, w: 150, h: 14 }] });
  check('B4 墨跡半數在框內不刪整行、記殘留遮蓋',
    nb1.erasedPerRect[0] === 0 && nb1.remainingPerRect[0] === 1 &&
    nb1.content.includes('right column'), JSON.stringify(nb1.erasedPerRect));
  // 尾段約 11pt 伸入框外鄰欄（舊門檻會刪）
  const nb2 = ContentRewrite.rewriteContent(neighbor,
    { eraseRects: [{ x: 71, y: 617, w: 220, h: 14 }] });
  check('B4 尾段伸入框外鄰欄不刪、記殘留遮蓋',
    nb2.erasedPerRect[0] === 0 && nb2.remainingPerRect[0] === 1 &&
    nb2.content.includes('stays'), JSON.stringify(nb2.erasedPerRect));
  // 原點在框右緣內、字身在框外鄰欄
  const edge = 'BT /F1 11 Tf 1 0 0 1 160 620 Tm (Neighbor column) Tj ET';
  const nb3 = ContentRewrite.rewriteContent(edge,
    { eraseRects: [{ x: 71, y: 617, w: 90, h: 14 }] });
  check('B4 原點在框緣但字身在鄰欄不刪',
    nb3.erasedPerRect[0] === 0 && nb3.content.includes('Neighbor'),
    nb3.content);

  /* ---- 刪一半：同框一運算子刪掉、另一運算子殘留 ---- */
  const half = 'BT /F1 12 Tf 1 0 0 1 72 700 Tm (Hello) Tj ET ' +
    'BT /F1 11 Tf 1 0 0 1 72 686 Tm ' +
    '(Left column phrase and right column phrase stays) Tj ET';
  const halfRw = ContentRewrite.rewriteContent(half,
    { eraseRects: [{ x: 71, y: 682, w: 92, h: 34 }] });
  check('刪一半 erased>0 且 remaining>0（走遮蓋分支）',
    halfRw.erasedPerRect[0] === 1 && halfRw.remainingPerRect[0] === 1 &&
    !halfRw.content.includes('Hello') &&
    halfRw.content.includes('right column'),
    JSON.stringify([halfRw.erasedPerRect, halfRw.remainingPerRect]));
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

  /* ---- B1 存檔重開：擦前段，後段在 pdf.js 的位置不變 ---- */
  {
    const d = await L.PDFDocument.create();
    const f = await d.embedFont(L.StandardFonts.Helvetica);
    const p = d.addPage([612, 792]);
    p.drawText('x', { x: 0, y: 0, size: 1, font: f });
    const fd = p.node.Resources().lookup(L.PDFName.of('Font'));
    const F = fd.entries()[0][0].toString();
    p.node.set(L.PDFName.of('Contents'), d.context.register(
      d.context.flateStream(
        `BT ${F} 1 Tf 12 0 0 12 100 700 Tm (Hello ) Tj (World) Tj ET`)));
    const w1 = [];
    const out1 = await ExportCore.buildPdf({
      PDFLib: L, fontkit, fontBytes, sources: [await d.save()],
      pages: [{ src: 0, srcIndex: 0, anns: [ann(100, 697, 27, 16, '你好', 12)] }],
      onWarning: m => w1.push(m)
    });
    const tc = await (await (await pdfjs.getDocument({ data: out1.slice() })
      .promise).getPage(1)).getTextContent();
    const world = tc.items.find(it => it.str.includes('World'));
    check('B1 存檔重開擦前段、後段位置不變且無警告',
      !!world && !tc.items.some(it => it.str.includes('Hello')) &&
      Math.abs(world.transform[4] - 130.67) < 1.5 && w1.length === 0,
      JSON.stringify(tc.items.map(it => [it.str, it.transform[4]])) +
        ' warn=' + w1.join('|'));
  }

  /* ---- 刪一半遮蓋分支（存檔重開）：刪掉一行、長行殘留 ---- */
  {
    const d = await L.PDFDocument.create();
    const f = await d.embedFont(L.StandardFonts.Helvetica);
    const p = d.addPage([612, 792]);
    p.drawText('x', { x: 0, y: 0, size: 1, font: f });
    const fd = p.node.Resources().lookup(L.PDFName.of('Font'));
    const F = fd.entries()[0][0].toString();
    p.node.set(L.PDFName.of('Contents'), d.context.register(
      d.context.flateStream([
        `BT ${F} 1 Tf 12 0 0 12 72 700 Tm (Hello) Tj ET`,
        `BT ${F} 1 Tf 11 0 0 11 72 686 Tm (Left column phrase and right column phrase stays) Tj ET`
      ].join('\n'))));
    const w2 = [];
    const out2 = await ExportCore.buildPdf({
      PDFLib: L, fontkit, fontBytes, sources: [await d.save()],
      pages: [{ src: 0, srcIndex: 0,
        anns: [ann(72, 683, 90, 32, '譯文', 12)] }],
      onWarning: m => w2.push(m)
    });
    const tc = await (await (await pdfjs.getDocument({ data: out2.slice() })
      .promise).getPage(1)).getTextContent();
    const txt = tc.items.map(it => it.str).join(' ');
    const d2b = await L.PDFDocument.load(out2);
    const c = d2b.getPage(0).node.Contents();
    const refs = c.asArray ? c.asArray() : [c];
    const stream = refs.map(r => Buffer.from(
      L.decodePDFRawStream(d2b.context.lookup(r)).decode())
      .toString('latin1')).join('\n');
    check('刪一半保留遮蓋並警告只移除一部分',
      !txt.includes('Hello') && txt.includes('right column') &&
      coverPath(stream, '71\\.5', '716', '91', '34') &&
      w2.some(m => m.includes('只移除一部分')),
      txt.slice(0, 120) + ' warn=' + w2.join('|'));
  }

  /* ---- B2 殘留偵測 fail-closed：每頁正文可刪、另有查不完的
     XObject 與譯文框重疊時，必須保留遮蓋並警告，不可誤判成功 ---- */
  {
    const d = await L.PDFDocument.create();
    const f = await d.embedFont(L.StandardFonts.Helvetica);
    const names = ['Subtype 間接物件', '巢狀 Resources fallback',
      '表單解碼失敗', '巢狀過深', 'XObject 查不到', 'Subtype 未知'];
    const pages = names.map(() => d.addPage([612, 792]));
    pages.forEach(p => p.drawText('x', { x: 0, y: 0, size: 1, font: f }));
    const fd = pages[0].node.Resources().lookup(L.PDFName.of('Font'));
    const [fontName, fontRef] = fd.entries()[0];
    const F = fontName.toString();
    const fontRes = () => d.context.obj(
      { Font: { [fontName.toString().slice(1)]: fontRef } });
    const makeForm = (content, opts) => {
      opts = opts || {};
      const s = d.context.flateStream(content);
      s.dict.set(L.PDFName.of('Type'), L.PDFName.of('XObject'));
      s.dict.set(L.PDFName.of('Subtype'), opts.subtypeRef ||
        L.PDFName.of(opts.subtype || 'Form'));
      s.dict.set(L.PDFName.of('BBox'), d.context.obj([0, 0, 612, 792]));
      if (!opts.noResources)
        s.dict.set(L.PDFName.of('Resources'), opts.resources || fontRes());
      return d.context.register(s);
    };
    const overlapText =
      `BT ${F} 1 Tf 13 0 0 13 72 700 Tm (Hidden form text) Tj ET`;
    const setPage = (page, xoEntries, extra) => {
      if (xoEntries) page.node.Resources().set(L.PDFName.of('XObject'),
        d.context.obj(xoEntries));
      page.node.set(L.PDFName.of('Contents'), d.context.register(
        d.context.flateStream(
          `BT ${F} 1 Tf 13 0 0 13 72 700 Tm (Updating the controller firmware) Tj ET\n` +
          extra)));
    };
    // 1 Subtype 為間接物件
    setPage(pages[0], { Fm0: makeForm(overlapText, {
      subtypeRef: d.context.register(L.PDFName.of('Form')) }) }, '/Fm0 Do');
    // 2 巢狀 form 無 Resources，內層名稱靠頁面字典解析
    const inner = makeForm(overlapText);
    const outer = makeForm('/FmInner Do', { noResources: true });
    setPage(pages[1], { FmOuter: outer, FmInner: inner }, '/FmOuter Do');
    // 3 表單串流解碼失敗（Flate 標籤配壞資料）
    const bad = d.context.stream(new Uint8Array([1, 2, 3, 4, 5, 6, 7]));
    bad.dict.set(L.PDFName.of('Type'), L.PDFName.of('XObject'));
    bad.dict.set(L.PDFName.of('Subtype'), L.PDFName.of('Form'));
    bad.dict.set(L.PDFName.of('BBox'), d.context.obj([0, 0, 612, 792]));
    bad.dict.set(L.PDFName.of('Filter'), L.PDFName.of('FlateDecode'));
    setPage(pages[2], { FmBad: d.context.register(bad) }, '/FmBad Do');
    // 4 巢狀 8 層，超過深度上限
    let nextRef = makeForm(overlapText);
    for (let i = 7; i >= 0; i--) {
      const res = d.context.obj({ XObject: { ['F' + (i + 1)]: nextRef } });
      nextRef = makeForm('/F' + (i + 1) + ' Do', { resources: res });
    }
    setPage(pages[3], { F0: nextRef }, '/F0 Do');
    // 5 Do 指向不存在的 XObject
    setPage(pages[4], { Fm0: makeForm('') }, '/Missing Do');
    // 6 Subtype 未知（非 Image/Form）
    setPage(pages[5], { Fm0: makeForm(overlapText, { subtype: 'PS' }) },
      '/Fm0 Do');

    const w3 = [];
    const out3 = await ExportCore.buildPdf({
      PDFLib: L, fontkit, fontBytes, sources: [await d.save()],
      pages: pages.map((p, i) => ({ src: 0, srcIndex: i,
        anns: [ann(72, 697, 320, 16, '更新控制器韌體', 13)] })),
      onWarning: m => w3.push(m)
    });
    const d3 = await L.PDFDocument.load(out3);
    names.forEach((name, i) => {
      const c = d3.getPage(i).node.Contents();
      const refs = c.asArray ? c.asArray() : [c];
      const stream = refs.map(r => {
        try {
          return Buffer.from(L.decodePDFRawStream(
            d3.context.lookup(r)).decode()).toString('latin1');
        } catch (e) { return ''; }
      }).join('\n');
      check('B2 fail-closed 保留遮蓋：' + name,
        coverPath(stream, '71\\.5', '714', '321', '18'),
        stream.slice(-400));
    });
    check('B2 fail-closed 每頁警告只移除一部分',
      w3.filter(m => m.includes('只移除一部分')).length === names.length,
      w3.join('|'));
  }

  console.log('\n翻譯取代持久化測試結果：' + pass + '/' + (pass + fail) + ' 通過');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
