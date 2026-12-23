// 產生 UI 測試用範例 PDF（test/fixtures/sample.pdf，2 頁 A4）。
// UI 測試（ui-zoom-selection / ui-core-edit / ui-shell / ui-v6 / ui-v7）
// 依賴此檔的版面座標：x=50、字級 13、行 y=700/680/650/620、頁面含圖片。
// 需先下載字型：node scripts/download-assets.js
// 用法：node scripts/gen-test-fixtures.js
const fs = require('fs');
const path = require('path');
const { PDFDocument, rgb } = require('@cantoo/pdf-lib');
const fontkit = require('@cantoo/fontkit');

(async () => {
  const root = path.join(__dirname, '..');
  const fontBytes = fs.readFileSync(path.join(root, 'assets', 'NotoSansTC-Regular.otf'));
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(fontBytes, { subset: true });
  doc.setTitle('PDF編輯器測試檔');
  doc.setAuthor('PDF Editor TW');

  const p1 = doc.addPage([595, 842]);
  p1.drawText('PDF編輯器測試檔', { x: 50, y: 760, size: 22, font, color: rgb(0.1, 0.1, 0.1) });
  const lines = [
    [700, '請用「選取文字」點下面這段文字測試看看'],
    [680, '看文字會不會在區塊內正確選取與複製'],
    [660, '這一行讓文字區塊包含多行內容以便編輯'],
    [650, '第二段文字用來測試三擊選整行功能'],
    [620, '金額範例：新台幣 12,345 元整']
  ];
  for (const [y, text] of lines)
    p1.drawText(text, { x: 50, y, size: 13, font, color: rgb(0, 0, 0) });
  // 向量形狀（內容窗格/物件樹測試需要）
  p1.drawRectangle({ x: 50, y: 520, width: 180, height: 60, borderColor: rgb(0.2, 0.4, 0.8), borderWidth: 2 });
  p1.drawLine({ start: { x: 50, y: 500 }, end: { x: 230, y: 500 }, thickness: 2, color: rgb(0.8, 0.2, 0.2) });
  // 既有圖片（圖片選取/拖曳測試需要）
  const png = fs.readFileSync(path.join(root, 'test', 'fixtures', 'ocr-chinese.png'));
  const img = await doc.embedPng(png);
  p1.drawImage(img, { x: 50, y: 330, width: 350, height: 115 });

  const p2 = doc.addPage([595, 842]);
  p2.drawText('第二頁', { x: 50, y: 760, size: 22, font });
  p2.drawText('這是第二頁的內容，用來測試翻頁與雙頁檢視。', { x: 50, y: 700, size: 13, font });
  p2.drawText('第二頁金額範例：新台幣 67,890 元整', { x: 50, y: 660, size: 13, font });

  const out = path.join(root, 'test', 'fixtures', 'sample.pdf');
  fs.writeFileSync(out, await doc.save());
  console.log('已產生', out);
})().catch((e) => { console.error(e); process.exit(1); });
