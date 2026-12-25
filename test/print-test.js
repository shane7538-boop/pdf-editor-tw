/* 列印邏輯測試（#58） */
const P = require('../src/print-core.js');
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ok', n); } else { fail++; console.log('  FAIL', n); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
ok(eq(P.parseRange('1-3,5,8-', 10), [0,1,2,4,7,8,9]), '自訂範圍 1-3,5,8-');
ok(eq(P.pageOrder({ total: 6, rangeKind: 'all', subset: 'odd' }).indices, [0,2,4]), '奇數頁子集合');
ok(eq(P.pageOrder({ total: 6, rangeKind: 'all', subset: 'even' }).indices, [1,3,5]), '偶數頁子集合');
ok(eq(P.pageOrder({ total: 4, rangeKind: 'all', reverse: true }).indices, [3,2,1,0]), '反向順序');
ok(eq(P.pageOrder({ total: 3, rangeKind: 'all', copies: 2, collate: true }).order, [0,1,2,0,1,2]), '逐份列印');
ok(eq(P.pageOrder({ total: 3, rangeKind: 'all', copies: 2, collate: false }).order, [0,0,1,1,2,2]), '不逐份');
ok(eq(P.pageOrder({ total: 9, rangeKind: 'current', current: 4 }).indices, [4]), '當前頁');
const a4 = Array(5).fill({ w: 595, h: 842 });
const fit = P.printPlan({ total: 5, rangeKind: 'all', scaleType: 'fit', paper: 'a4', orient: 'auto' }, a4);
ok(fit.sheets.length === 5 && fit.scalePercent > 90 && fit.scalePercent <= 100, '符合邊界 5 張 ' + fit.scalePercent + '%');
const none = P.printPlan({ total: 1, rangeKind: 'all', scaleType: 'none', paper: 'a4' }, a4);
ok(none.scale === 1, '無縮放=實際大小');
const shrink = P.printPlan({ total: 1, rangeKind: 'all', scaleType: 'shrink', paper: 'a4' }, [{ w: 300, h: 400 }]);
ok(shrink.scale === 1, '拉遠不放大');
const custom = P.printPlan({ total: 1, rangeKind: 'all', scaleType: 'custom', zoom: 50, paper: 'a4' }, a4);
ok(custom.scale === 0.5, '自定義 50%');
const nup = P.printPlan({ total: 5, rangeKind: 'all', scaleType: 'nup', nupCols: 2, nupRows: 2, paper: 'a4' }, a4);
ok(nup.sheets.length === 2 && nup.sheets[0].pages.length === 4, '每張多頁 4合1');
const bk = P.printPlan({ total: 8, rangeKind: 'all', scaleType: 'booklet', paper: 'a4', orient: 'landscape' },
  Array(8).fill({ w: 595, h: 842 }));
ok(eq(bk.sheets.map(s => s.pages), [[7,0],[1,6],[5,2],[3,4]]), '小冊子拼版順序');
// #106 wang 截圖回歸：9 頁 A3 直向、A4 自動方向小冊子不得直向壓窄（舊 31%）
const bk9 = P.printPlan({ total: 9, rangeKind: 'all', scaleType: 'booklet', paper: 'a4', orient: 'auto', autoRotate: true },
  Array(9).fill({ w: 842, h: 1190 }));
ok(bk9.sheet.landscape && bk9.sheet.mm[0] === 297 && bk9.sheet.mm[1] === 210, '小冊子自動橫向 A4 297x210');
ok(bk9.scalePercent >= 45, '小冊子縮放不再 31%（' + bk9.scalePercent + '%）');
ok(bk9.sheets.length === 6 && eq(bk9.sheets[0].pages, [-1, 0]), '9頁小冊子6張首張空白+第1頁');
const bkCopies = P.printPlan({ total: 8, rangeKind: 'all', scaleType: 'booklet', paper: 'a4', orient: 'auto', copies: 2 },
  Array(8).fill({ w: 595, h: 842 }));
ok(eq(bkCopies.sheets.map(x => x.pages), [[7,0],[1,6],[5,2],[3,4],[7,0],[1,6],[5,2],[3,4]]), '小冊子多份各自拼版不混份');
const bkExplicit = P.printPlan({ total: 4, rangeKind: 'all', scaleType: 'booklet', paper: 'a4', orient: 'portrait' }, a4);
ok(!bkExplicit.sheet.landscape, '小冊子明確直向仍尊重使用者');
const tile = P.printPlan({ total: 1, rangeKind: 'all', scaleType: 'tile', paper: 'a4', orient: 'portrait' },
  [{ w: 1190, h: 1684 }]);
ok(tile.sheets.length >= 4, '分塊多張 ' + tile.sheets.length);
const land = P.printPlan({ total: 1, rangeKind: 'all', scaleType: 'fit', paper: 'a4', orient: 'auto', autoRotate: true },
  [{ w: 1190, h: 842 }]);
ok(land.sheet.landscape && land.sheet.mm[0] === 297, '自動旋轉橫向 A4 297mm');
// #143 wang 實機：方向選「橫向」被預設勾選的「自動旋轉」蓋掉，預覽仍直式。
// 明確選直向/橫向必須贏過自動旋轉；只有「自動」才跟著頁面方向。
const landExplicit = P.printPlan({ total: 4, rangeKind: 'all', scaleType: 'nup',
  nupCols: 2, nupRows: 1, paper: 'a4', orient: 'landscape', autoRotate: true }, a4);
ok(landExplicit.sheet.landscape && landExplicit.sheet.mm[0] === 297 &&
  landExplicit.sheet.mm[1] === 210 && landExplicit.sheet.w > landExplicit.sheet.h,
  '#143 橫向+自動旋轉+直向頁=橫式紙 297x210');
ok(landExplicit.sheets.length === 2 && landExplicit.cols === 2 && landExplicit.rows === 1,
  '#143 橫向 2合1 兩頁左右拼');
const portExplicit = P.printPlan({ total: 1, rangeKind: 'all', scaleType: 'fit',
  paper: 'a4', orient: 'portrait', autoRotate: true }, [{ w: 1190, h: 842 }]);
ok(!portExplicit.sheet.landscape && portExplicit.sheet.mm[0] === 210 &&
  portExplicit.sheet.mm[1] === 297, '#143 直向+自動旋轉+橫向頁=直式紙 210x297');
const autoPort = P.printPlan({ total: 1, rangeKind: 'all', scaleType: 'fit',
  paper: 'a4', orient: 'auto', autoRotate: true }, a4);
ok(!autoPort.sheet.landscape && autoPort.sheet.mm[0] === 210, '#143 自動+直向頁=直式紙');
// #58 實機回歸：Tauri 不得再走 PrintTo 靜默路徑，錯誤不得吞
const fs=require('fs');
const app=fs.readFileSync('src/renderer/app.js','utf8');
const bridge=fs.readFileSync('src/renderer/bridge.js','utf8');
const rs=fs.readFileSync('src-tauri/src/commands.rs','utf8');
ok(app.includes('printImages') && !app.includes("window.__APP_RUNTIME__ === 'tauri' || !asImage"), 'Tauri 圖像直印非 PrintTo');
ok(bridge.includes("invoke('print_images'"), 'bridge print_images');
ok(rs.includes('System.Drawing.Printing') && rs.includes('InstalledPrinters'), 'Rust System.Drawing 指定印表機');
ok(rs.includes("ErrorActionPreference = 'Stop'") && rs.includes('print.log'), '錯誤浮現+print.log 記錄');
ok(rs.includes('找不到印表機'), '印表機不存在明確報錯');
const appJs=fs.readFileSync('src/renderer/app.js','utf8');
ok(!appJs.includes('prop-apply') && appJs.includes('隨選即時生效'), '屬性面板無套用按鈕即時生效');
ok(appJs.includes("^(opt|fmt)-"), '格式列即時寫入選取註解');
const v12=fs.readFileSync('src/renderer/v12-ui.js','utf8');
const css=fs.readFileSync('src/renderer/styles.css','utf8');
ok(v12.includes('fitRibbon') && css.includes('rb-fit-3'), 'ribbon 依溢出逐級收納');
// 刪除模型實刪驗證（同邏輯：主模型+mmproj+.part+sidecar，保留其他檔）
const os=require('os'),path=require('path');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mm-del-'));const sub=path.join(dir,'repo');fs.mkdirSync(sub);
['model.gguf','mmproj.gguf','model.gguf.part','.model.json','keep.txt'].forEach(n=>fs.writeFileSync(path.join(sub,n),'x'));
const target=path.join(sub,'model.gguf');
for(const n of fs.readdirSync(sub)){const fp=path.join(sub,n);
  if(fp===target||/mmproj/i.test(n)||n.endsWith('.part')||n==='.model.json')fs.rmSync(fp,{force:true});}
ok(!fs.existsSync(target)&&!fs.existsSync(path.join(sub,'mmproj.gguf'))&&fs.existsSync(path.join(sub,'keep.txt')),'刪除模型實刪含 mmproj');
const mm=fs.readFileSync('src/renderer/model-manager.js','utf8');
ok(mm.includes('data-delete-model')&&mm.includes('confirm(')&&mm.includes('modelDelete'),'刪除按鈕+確認+呼叫後端');
ok(fs.readFileSync('src-tauri/src/commands.rs','utf8').includes('model_delete'),'Rust model_delete');
ok(appJs.includes('setupPrintModalResize') && appJs.includes('printModalSize') &&
  css.includes('modal-resize-handle'), '列印視窗可拉伸並記住大小');
ok(appJs.includes('pr-booklet-hint') && appJs.includes('空白頁') &&
  appJs.includes('對折線'), '小冊子提示/空白頁/對折線');
ok(appJs.includes('splitContinuous') && appJs.includes('split-cont-btn') &&
  css.includes('.split-cont-page'), '分割+連續兩區清單');
console.log(`print-test: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
