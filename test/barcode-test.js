/* 條碼格式測試（#10 擴充）：EAN-8 / UPC-A / Code 39 / ITF + 未知格式 throw。
   檢查碼用已知範例：EAN-8 9638507→96385074、UPC-A 03600029145→036000291452。 */
const BarcodeCore = require('../src/barcode.js');
let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (detail ? ' — ' + detail : '')); }
}
function throws(fn) { try { fn(); return false; } catch (e) { return true; } }

const ean8 = BarcodeCore.encode('ean8', '9638507');
check('EAN-8 檢查碼', ean8.text === '96385074', ean8.text);
check('EAN-8 模組數 67', ean8.modules.length === 67);
check('EAN-8 13 位輸入拒絕', throws(() => BarcodeCore.encode('ean8', '1234567890123')));

const upca = BarcodeCore.encode('upca', '03600029145');
check('UPC-A 檢查碼', upca.text === '036000291452', upca.text);
check('UPC-A 模組數 95', upca.modules.length === 95);
check('UPC-A 圖樣等同前置0 EAN-13',
  JSON.stringify(upca.modules) === JSON.stringify(BarcodeCore.encode('ean13', '003600029145').modules));

const c39 = BarcodeCore.encode('code39', 'ABC-123');
check('Code39 文字正規化', c39.text === 'ABC-123');
check('Code39 小寫自動轉大寫', BarcodeCore.encode('code39', 'abc').text === 'ABC');
// 每字 9 元素（3 寬×2 + 6 窄 = 12 模組）+ 字間隙 1；含起訖 * 共 9 字
check('Code39 模組數', c39.modules.length === 9 * 12 + 8, String(c39.modules.length));
check('Code39 不支援字元 throw', throws(() => BarcodeCore.encode('code39', 'A@B')));

const itf = BarcodeCore.encode('itf', '123456');
check('ITF 模組數', itf.modules.length === 4 + 3 * 14 + 4, String(itf.modules.length));
check('ITF 奇數位補 0', BarcodeCore.encode('itf', '123').text === '0123');
check('ITF 無數字 throw', throws(() => BarcodeCore.encode('itf', 'abc')));

check('未知格式 throw（不再靜默 fallback Code128）',
  throws(() => BarcodeCore.encode('datamatrix', 'x')));
check('Code128 仍正常', BarcodeCore.encode('code128', 'ABC-123').modules.length === 112);

console.log('barcode-test: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
