/* v9 核心測試：校對/自由螢光匯出、混色 ExtGState、Email、ICC、快捷鍵、
   閱讀順序/標籤樹、3D 掃描、拼字窗格。存檔重開驗底層。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PDFLib = require('@cantoo/pdf-lib');
const fontkit = require('@cantoo/fontkit');
const V9 = require('../src/v9-core.js');
const Core2 = require('../src/core2.js');
const ExportCore = require('../src/export-core.js');

let passed = 0;
function ok(cond, name) { assert(cond, name); passed++; console.log('ok -', name); }

(async () => {
  /* 快捷鍵 */
  ok(V9.normalizeCombo('shift+ctrl+h') === 'Ctrl+Shift+H', 'combo 正規化');
  ok(V9.comboFromEvent({ key: 'e', ctrlKey: true, shiftKey: true }) === 'Ctrl+Shift+E', 'event 組合鍵');
  ok(V9.isBindableCombo('Ctrl+Shift+E') && !V9.isBindableCombo('E'), '可指派判斷');
  const conflict = V9.findShortcutConflict({ save: 'Ctrl+P' }, 'print', 'Ctrl+P');
  ok(conflict === 'save', '衝突偵測');
  const resolved = V9.resolveShortcuts({ save: 'Ctrl+Alt+S' });
  ok(resolved.map.save === 'Ctrl+Alt+S' && resolved.byCombo['Ctrl+Alt+S'] === 'save', '自訂對照');
  ok(V9.resolveShortcuts({}).map.saveAs === 'Ctrl+Shift+S', '#7 另存預設 Ctrl+Shift+S');
  ok(resolved.conflicts.length === 0, '無衝突');

  /* Email */
  ok(V9.buildMailto({ to: 'a@b.com', subject: '測試 文件', body: 'hi' })
    .startsWith('mailto:a@b.com?subject='), 'mailto 組裝');
  ok(V9.emailFileName('a/b:c') === 'a_b_c.pdf', '附件檔名清理');

  /* 校對 */
  ok(V9.proofMarkText({ proofType: 'insert', text: '新字' }) === '∧ 新字', '插入標記文字');
  ok(V9.proofMarkText({ proofType: 'delete', text: '' }) === '✕ 刪除', '刪除標記文字');

  /* ICC 解析（內建 sRGB） */
  const iccBytes = fs.readFileSync(path.join(__dirname, '..', 'assets', 'sRGB.icc'));
  const info = V9.parseIccProfile(iccBytes);
  ok(info.ok && info.colorSpace === 'RGB' && info.components === 3, 'sRGB ICC 解析: ' + JSON.stringify(info));
  ok(!V9.parseIccProfile(new Uint8Array([1, 2, 3])).ok, '非 ICC 拒絕');

  /* 閱讀順序（雙欄先左後右） */
  const lines = [
    { text: '右欄一', x: 320, y: 700, w: 200, h: 12, size: 12 },
    { text: '左欄一', x: 60, y: 700, w: 200, h: 12, size: 12 },
    { text: '左欄二', x: 60, y: 680, w: 200, h: 12, size: 12 },
    { text: '右欄二', x: 320, y: 680, w: 200, h: 12, size: 12 },
    { text: '標題', x: 60, y: 740, w: 200, h: 20, size: 20 }
  ];
  const blocks = V9.readingOrderBlocks(lines, 595);
  ok(blocks.length >= 2 && blocks[0].text.includes('標題'), '順序區塊標題在前');
  const joined = blocks.map(b => b.text).join('|');
  ok(joined.indexOf('左欄') < joined.indexOf('右欄'), '雙欄先左後右: ' + joined);

  /* 拼字窗格 */
  const items = V9.spellPaneItems(['The quick brown fox recieve teh package', 'hello world'],
    Core2.spellCheck, []);
  ok(items.some(i => i.word === 'recieve' && i.page === 0), '拼字窗格抓錯字');
  ok(V9.suggestWords('recieve', ['receive', 'recipe', 'hello']).includes('receive'), '拼字建議');

  /* 匯出：校對/自由螢光/混色/ICC/標籤 存檔重開 */
  const fontBytes = fs.readFileSync(path.join(__dirname, '..', 'assets', 'NotoSansTC-Regular.otf'));
  const src = await PDFLib.PDFDocument.create();
  const sp = src.addPage([595, 842]);
  sp.drawText('Hello proofing world', { x: 60, y: 760, size: 14 });
  const srcBytes = await src.save();
  const pages = [{
    src: 0, srcIndex: 0, w: 595, h: 842,
    anns: [
      { id: 1, type: 'proof', proofType: 'insert', text: '插入字', x: 120, y: 750, w: 10, h: 12, color: '#c62828', size: 12 },
      { id: 2, type: 'proof', proofType: 'delete', text: '', x: 60, y: 752, w: 80, h: 14, color: '#c62828', size: 12 },
      { id: 3, type: 'freehighlight', points: [[60, 720], [160, 725], [260, 718]], color: '#ffee58', lineWidth: 14, opacity: 1, blendMode: 'Multiply' },
      { id: 4, type: 'rect', x: 300, y: 600, w: 120, h: 80, color: '#1565c0', lineWidth: 3, opacity: 0.8, blendMode: 'Screen' }
    ]
  }];
  const out = await ExportCore.buildPdf({
    PDFLib, fontkit, fontBytes, sources: [srcBytes], pages,
    metadata: { title: 'v9 測試' }, flattenForms: true,
    icc: { bytes: iccBytes, name: 'sRGB IEC61966-2.1', intent: 'relative' },
    tags: { pagesBlocks: [[
      { kind: 'H1', preview: '標題', text: '標題' },
      { kind: 'P', preview: '內文段落', text: '內文段落' }
    ]], lang: 'zh-Hant' }
  });
  const raw = Buffer.from(out).toString('latin1');
  ok(out.length > 1000, 'v9 匯出產生 PDF');
  ok(raw.includes('/Multiply') && raw.includes('/Screen'), '混色 /BM 寫入 ExtGState');
  ok(raw.includes('/ExtGState'), 'ExtGState 資源存在');
  const reopened = await PDFLib.PDFDocument.load(out);
  const intents = V9.readOutputIntents(reopened, PDFLib);
  ok(intents.length === 1 && intents[0].hasProfile, 'ICC 輸出意圖重開可讀: ' + JSON.stringify(intents));
  const tree = V9.readStructTree(reopened, PDFLib);
  ok(tree && JSON.stringify(tree).includes('Document'), '標籤樹重開可讀');
  ok(JSON.stringify(tree).includes('標題'), '標籤樹含標題元素');
  const lang = reopened.catalog.lookup(PDFLib.PDFName.of('Lang'));
  ok(lang && lang.decodeText() === 'zh-Hant', '文件語言寫入');

  /* 3D 掃描：嵌入 stl + 3D 註解 */
  const doc3d = await PDFLib.PDFDocument.create();
  const p3 = doc3d.addPage([595, 842]);
  await doc3d.attach(new Uint8Array([1, 2, 3]), 'model.stl', { description: '3D 模型' });
  const annot = doc3d.context.obj({
    Type: 'Annot', Subtype: '3D', Rect: [100, 100, 300, 300],
    NM: PDFLib.PDFHexString.fromText('引擎模型')
  });
  p3.node.set(PDFLib.PDFName.of('Annots'),
    doc3d.context.obj([doc3d.context.register(annot)]));
  const doc3dReloaded = await PDFLib.PDFDocument.load(await doc3d.save());
  const scan = V9.scan3D(doc3dReloaded, PDFLib);
  ok(scan.annots.length === 1 && scan.annots[0].name === '引擎模型', '3D 註解掃描');
  ok(scan.models.some(m => m.format === 'STL'), '嵌入模型掃描');
  const scan2 = V9.scan3D(reopened, PDFLib);
  ok(scan2.models.length === 0 && scan2.annots.length === 0, '無 3D 文件回空');

  console.log('\nv9-test: ' + passed + ' passed');
})().catch(e => { console.error(e); process.exit(1); });
