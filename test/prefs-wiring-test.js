/* #64 偏好設定接線測試：斷言設定真的生效（非僅存在） */
const fs = require('fs'); const path = require('path');
const PDFLib = require('@cantoo/pdf-lib');
const fontkit = require('@cantoo/fontkit');
const V8 = require('../src/v8-core.js');
const ExportCore = require('../src/export-core.js');
const { encryptPdf } = require('../src/protect.js');
let pass = 0, fail = 0;
const check = (n, ok, d) => { ok ? pass++ : fail++; console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };

(async () => {
  const keys = V8.PREF_CATEGORIES.flatMap(c => c.settings.map(s => s.key));
  ['colorIntent', 'fallbackFont'].forEach(k =>
    check('已移除假選項 ' + k, !keys.includes(k)));
  // uiLanguage 已實作（繁中/英文/俄文），守它存在且選項正確
  const uiLang = V8.PREF_CATEGORIES.flatMap(c => c.settings).find(s => s.key === 'uiLanguage');
  check('uiLanguage 已實作', !!uiLang && uiLang.options.map(o => o[0]).join(',') === 'system,zh-Hant,en,ru');
  check('encryptMethod 有 AES-128 選項',
    JSON.stringify(V8.PREF_CATEGORIES).includes('AES-128'));
  // helpers
  check('stampDateFormat', V8.formatStampDate('YYYY/MM/DD HH:mm', new Date(2026, 0, 2, 3, 4)) === '2026/01/02 03:04');
  check('measureUnit mm', V8.measureConvert(72, 'mm', 1) === '25.4');
  check('measureDecimals', V8.measureConvert(72, 'in', 3) === '1.000');
  check('measureArea cm2', V8.measureConvert(72 * 72, 'cm', 2, true) === '6.45');
  check('newPageSize letter', V8.blankPageSize('letter').w === 612);
  check('newPageSize same', V8.blankPageSize('same', 300, 400).h === 400);
  check('bookmarkZoom 100', V8.bookmarkZoomValue('100', 2) === 1);
  check('bookmarkZoom keep', V8.bookmarkZoomValue('keep', 1.5) === 1.5);
  check('bookmarkZoom fit', V8.bookmarkZoomValue('fit', 1.5) === null);
  check('readRate clamp', V8.clampNum(9, 0.5, 2, 1) === 2 && V8.clampNum('x', 0.5, 2, 1) === 1);

/* 嚴格消費點檢查（併入 scripts/property-audit.js 的嚴格版，修盲點）：
   消費來源 = renderer 全部 JS + src/*.js，排除定義檔 src/v8-core.js
   （含定義檔時每個 key 都命中自己的定義，永遠通過）；
   且只認 prefs 物件讀取 / key 字串字面參照，同名函式與其他物件欄位
   （restoreSession()、v3store.layout、entry.signerName）不算接線。
   掃描前剝除註解，避免註解裡寫 key 名就假通過。 */
function stripComments(src) {
  let out = '', i = 0, q = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (q) { out += c; if (c === '\\') { out += n || ''; i += 2; continue; }
      if (c === q) q = null; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i++;
  }
  return out;
}
function strictUnwiredPrefs(ROOT, prefKeys) {
  const files = fs.readdirSync(path.join(ROOT, 'src/renderer'))
    .filter(f => f.endsWith('.js') && f !== 'acad-ts.min.js').map(f => 'src/renderer/' + f)
    .concat(fs.readdirSync(path.join(ROOT, 'src'))
      .filter(f => f.endsWith('.js') && f !== 'v8-core.js').map(f => 'src/' + f));
  const texts = files.map(f => stripComments(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  return prefKeys.filter(k => {
    const read = new RegExp(
      '(prefs\\(\\)|prefs3?|store\\.prefs|s0?\\.prefs|\\bp)\\s*\\.\\s*' + k + '\\b' +
      '|\\.prefs[^)\\n]*\\)\\s*\\.\\s*' + k + '\\b' +
      '|[\'"]' + k + '[\'"]');
    return !texts.some(t => read.test(t));
  });
}
  const ROOT = path.join(__dirname, '..');
  const unwired = strictUnwiredPrefs(ROOT, keys);
  check('全部 ' + keys.length + ' 項偏好嚴格消費點檢查（排除定義檔）',
    unwired.length === 0, unwired.join(','));
  keys.forEach(k => check('消費點 ' + k, !unwired.includes(k)));
  const v8js = fs.readFileSync(path.join(ROOT, 'src/renderer/v8.js'), 'utf8');
  check('UNWIRED 為空', /UNWIRED_PREFS = new Set\(\[\]\)/.test(v8js));
  check('舊 layout 值遷移 compact→minimal / wide→standard',
    V8.mergePrefs({ layout: 'compact' }).layout === 'minimal' &&
    V8.mergePrefs({ layout: 'wide' }).layout === 'standard' &&
    V8.mergePrefs({ layout: 'reading' }).layout === 'reading');
  check('舊設定值相容不報錯', V8.mergePrefs({ notePopup: false, email: 'a@b.c' }).email === 'a@b.c');

  // 加密演算法真的不同（/V 版本）
  const doc = await PDFLib.PDFDocument.create(); doc.addPage([595, 842]);
  const plain = await doc.save();
  const e256 = Buffer.from(await encryptPdf(plain, { userPassword: 'pw123456', algorithm: 'AES-256' })).toString('latin1');
  const e128 = Buffer.from(await encryptPdf(plain, { userPassword: 'pw123456', algorithm: 'AES-128' })).toString('latin1');
  check('AES-256 加密 /V 5', /\/V 5/.test(e256));
  check('AES-128 加密 /V 4', /\/V 4/.test(e128));

  // 匯出：docLanguage / organization / optimize / embedSubset
  const fontBytes = fs.readFileSync(path.join(__dirname, '..', 'assets', 'NotoSansTC-Regular.otf'));
  const base = { PDFLib, fontkit, fontBytes, sources: [plain], sourceFields: [[]],
    pages: [{ src: 0, srcIndex: 0, blank: false, rot: 0, anns: [
      { type: 'text', text: '測試', x: 60, yTop: 720, w: 200, size: 14, color: '#000000' }] }],
    formValues: {}, metadata: { title: 'T' }, bookmarks: [], attachments: [] };
  const out = await ExportCore.buildPdf(Object.assign({}, base,
    { docLanguage: 'zh-Hant', organization: '測試單位', optimize: true, embedSubset: true }));
  const raw = Buffer.from(out).toString('latin1');
  const reopened = await PDFLib.PDFDocument.load(out);
  const lang = reopened.catalog.get(PDFLib.PDFName.of('Lang'));
  check('docLanguage 寫入 Lang', !!lang && reopened.context.lookup(lang).decodeText() === 'zh-Hant');
  check('organization 寫入 Creator', (reopened.getCreator() || '').includes('測試單位'), reopened.getCreator());
  check('optimize 物件串流', raw.includes('/ObjStm'));
  const outNoOpt = await ExportCore.buildPdf(Object.assign({}, base, { optimize: false }));
  check('optimize 關閉無 ObjStm', !Buffer.from(outNoOpt).toString('latin1').includes('/ObjStm'));
  const outFull = await ExportCore.buildPdf(Object.assign({}, base, { embedSubset: false }));
  check('embedFonts 關閉完整嵌入檔案較大', outFull.length > out.length,
    outFull.length + ' > ' + out.length);

  console.log(`\nprefs-wiring: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
