const assert = require('assert');
const I = require('../src/i18n-core.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };
ok(I.resolveLocale('system', 'zh-TW') === 'zh-Hant', 'zh system');
ok(I.resolveLocale('system', 'ru-RU') === 'ru', 'ru system');
ok(I.resolveLocale('system', 'en-US') === 'en', 'en system');
ok(I.resolveLocale('system', 'ja-JP') === 'en', 'other->en');
ok(I.resolveLocale('ru', 'zh-TW') === 'ru', 'pref wins');
ok(I.resolveLocale(undefined, undefined) === 'en', 'default');
ok(I.t('en', '檔案') === 'File', 'en file');
ok(I.t('ru', '檔案') === 'Файл', 'ru file');
ok(I.t('zh-Hant', '檔案') === '檔案', 'zh identity');
ok(I.t('en', '未收錄字串') === '未收錄字串', 'fallback zh');
const tabs = ['檔案','首頁','視圖','註解','保護','表單','組織','轉換','分享','重新檢視','輔助功能','書籤','幫助'];
tabs.forEach(z => { ok(I.t('en', z) !== z, 'en tab ' + z); ok(I.t('ru', z) !== z, 'ru tab ' + z); });
ok(Object.keys(I.DICT.en).length >= 40, 'en dict size');
ok(Object.keys(I.DICT.ru).length >= 40, 'ru dict size');
// 偏好設定全部字串（分類/標籤/選項/說明）都有 en/ru 翻譯
const V8 = require('../src/v8-core.js');
const prefStrings = new Set();
for (const c of V8.PREF_CATEGORIES) {
  prefStrings.add(c.name); if (c.note) prefStrings.add(c.note);
  for (const s of c.settings) {
    prefStrings.add(s.label); if (s.group) prefStrings.add(s.group);
    (s.options || []).forEach(o => prefStrings.add(o[1]));
  }
}
for (const z of prefStrings) {
  if (!/[\u4e00-\u9fff]/.test(z)) continue;
  ok(z in I.DICT.en, 'en pref string: ' + z);
  ok(z in I.DICT.ru, 'ru pref string: ' + z);
}
// 主介面 index.html 靜態中文文字都有 en/ru 翻譯
const fs = require('fs'); const path = require('path');
let html = fs.readFileSync(path.join(__dirname, '..', 'src/renderer/index.html'), 'utf8');
html = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
const mainStrings = new Set();
for (const m of html.matchAll(/>([^<>]+)</g)) {
  const t = m[1].trim();
  if (t && /[\u4e00-\u9fff]/.test(t)) mainStrings.add(t);
}
for (const z of mainStrings) {
  if (/v\d+\.\d+\.\d+/.test(z)) continue; // 版號標題隨版本變，不入字典
  const base = z.replace(/（[A-Z]）$/, '');
  ok(base in I.DICT.en, 'en main string: ' + z);
  ok(base in I.DICT.ru, 'ru main string: ' + z);
}
// #154 回歸：Tauri 打包必須複製 i18n-core.js，否則 Windows 版選 English
// 字典載入 404、介面靜默不切換（Electron 直接跑 src/ 測不出來）。
const prepare = fs.readFileSync(
  path.join(__dirname, '..', 'scripts/prepare-tauri-frontend.js'), 'utf8')
  .replace(/\r\n/g, '\n');
const coreList = prepare.match(/const coreFiles = \[([\s\S]*?)\];/);
ok(!!coreList, 'prepare coreFiles list exists');
const coreFiles = new Set([...coreList[1].matchAll(/'([a-z0-9-]+\.js)'/g)].map(m => m[1]));
ok(coreFiles.has('i18n-core.js'), 'prepare coreFiles includes i18n-core.js (#154)');
ok(prepare.includes('libMissing'), 'prepare has dist lib missing gate (#154)');
// renderer 以 ../<core>.js 引用的每個核心檔都必須在打包清單內
const rendererDir = path.join(__dirname, '..', 'src/renderer');
for (const name of fs.readdirSync(rendererDir)) {
  if (!/\.(js|html)$/.test(name)) continue;
  const text = fs.readFileSync(path.join(rendererDir, name), 'utf8');
  for (const m of text.matchAll(/\.\.\/([a-z0-9-]+\.js)/g))
    ok(coreFiles.has(m[1]), `prepare packs ../${m[1]} referenced by ${name}`);
}
// #154 全面覆蓋守門（wang 2026-12-26 多張截圖漏譯）：
// en/ru 字典 key 必須完全對等、譯文不得殘留中文（語言本名除外）
const enKeys = Object.keys(I.DICT.en), ruKeys = Object.keys(I.DICT.ru);
ok(enKeys.length === ruKeys.length, 'en/ru dict parity size');
for (const k of enKeys) ok(k in I.DICT.ru, 'ru dict has key: ' + k);
for (const loc of ['en', 'ru'])
  for (const [k, v] of Object.entries(I.DICT[loc])) {
    if (k === '🇹🇼 繁體中文') continue; // 語言本名保留
    ok(!/[\u4e00-\u9fff]/.test(v), loc + ' translation has no CJK: ' + k + ' => ' + v);
  }
// index.html 的 title/placeholder/aria-label 也全部要有翻譯（先前只驗文字節點）
const attrStrings = new Set();
for (const m of html.matchAll(/(?:title|placeholder|aria-label)="([^"]+)"/g))
  if (/[\u4e00-\u9fff]/.test(m[1])) attrStrings.add(m[1].trim());
for (const z of attrStrings) {
  ok(!/[\u4e00-\u9fff]/.test(I.t('en', z)), 'en attr string: ' + z);
  ok(!/[\u4e00-\u9fff]/.test(I.t('ru', z)), 'ru attr string: ' + z);
}
// wang 截圖漏譯區：Share/Review 功能列、左側窗格、AI 面板、偏好殘留、狀態列
const screenshotStrings = [
  '寄送 Email', '作品集列印', '覆寫儲存', '動作編輯器', '多文件搜尋', '取代字型',
  '拼字窗格', '順序窗格', '標籤窗格', '3D 模型樹', '順序', '標籤', '拼字',
  'AI 結果', '模型狀態', '總結／翻譯', 'AI 對話', '翻譯取代', '翻譯目標語言',
  '目前模型：尚未啟動', '偏好設定已即時套用並保存', '模型管理（本機模型下載/啟動）',
  '下載/啟動本機模型、查看推論狀態都在模型管理；開啟前會先儲存目前偏好設定。',
  'AI 跑在哪裡', '我的模型', '推薦下載', '搜尋下載', '進階設定',
  '視覺模型', '加速模型', 'LoRA 模型', '不使用',
  '★ 建議使用 LoRA 模型：Muse-Glimmer-1.5-30B-LoRA.gguf（LoRA 要與主模型同家族/版本才適合套用，下載後自行挑選、不自動套用）。自行挑選，不自動套用。',
  'LoRA 模型：尚無已下載的 LoRA，可到搜尋下載自行勾選；下載後不會自動套用。自行挑選，不自動套用。'
];
for (const z of screenshotStrings) {
  ok(!/[\u4e00-\u9fff]/.test(I.t('en', z)), 'en screenshot string: ' + z);
  ok(!/[\u4e00-\u9fff]/.test(I.t('ru', z)), 'ru screenshot string: ' + z);
}
// 動態組合字串（計數/數字樣式）不得殘留中文
for (const z of ['（已設定 3 顆）',
  '共 37 類、91 項設定；標「無設定」的類別為誠實標記（離線定位或尚未實作），不是假按鈕。',
  '目前文件：（未開啟）']) {
  ok(!/[\u4e00-\u9fff]/.test(I.t('en', z)), 'en composite: ' + z);
  ok(!/[\u4e00-\u9fff]/.test(I.t('ru', z)), 'ru composite: ' + z);
}
// #154 逐介面守門（wang 2026-12-26 多張截圖：模型/AI/書籤/巨集/圖章庫/
// 多文件搜尋…）：掃描全部 renderer JS 的中文動態字串字面值，
// 英/俄翻譯後不得殘留中文。新增對話框/狀態字串沒補字典就會紅。
for (const name of fs.readdirSync(rendererDir)) {
  if (!/\.js$/.test(name) || name.endsWith('.min.js')) continue;
  const src = fs.readFileSync(path.join(rendererDir, name), 'utf8');
  const strs = new Set();
  for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
    const s = (m[1] || m[2] || m[3] || '').replace(/<[^>]+>/g, ' ').trim();
    if (/[\u4e00-\u9fff]/.test(s) && s.length < 300) strs.add(s);
  }
  for (const z of strs) {
    ok(!/[\u4e00-\u9fff]/.test(I.t('en', z)), 'en dynamic ' + name + ': ' + z);
    ok(!/[\u4e00-\u9fff]/.test(I.t('ru', z)), 'ru dynamic ' + name + ': ' + z);
  }
}
// 疊字守門：對話框勾選標籤不鎖寬、圖章格彈性換行
const css = fs.readFileSync(path.join(rendererDir, 'styles.css'), 'utf8');
ok(css.includes('label:has(> input[type=checkbox])'), 'modal checkbox labels flexible (#154)');
ok(css.includes('minmax(min(140px,100%),1fr)'), 'stamp grid flexible (#154)');
ok(css.includes('overflow-wrap:anywhere'), 'long en/ru words wrap (#154)');
console.log(`i18n-test: ${n} passed, 0 failed`);
