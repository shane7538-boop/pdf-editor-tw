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
console.log(`i18n-test: ${n} passed, 0 failed`);
