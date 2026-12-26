/* 翻譯取代段落篩選依目標語言（wang 回報：選俄文後顯示
   「範圍內沒有需要翻譯的段落（可能已是中文）」——舊篩選寫死目標
   是中文，中文段落一律跳過）。目標俄文時中文/英文都要翻、已是
   俄文才跳過；錯誤訊息依目標語言；切換語言清掉舊預覽重新篩選。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const A = require('../src/agent-core.js');

let passed = 0;
function ok(cond, name) { assert(cond, name); passed++; console.log('ok -', name); }

const ZH = '警告：請在使用前閱讀安全指南，並確認電源已經關閉';
const EN = 'Warning: please read the safety guide and make sure the power is off before you use this device';
const RU = 'Предупреждение: перед использованием прочитайте руководство по безопасности';
const JA = '警告：使用する前に安全ガイドをお読みください';
const KO = '경고: 사용하기 전에 안전 가이드를 읽으십시오';
const TH = 'คำเตือน: โปรดอ่านคู่มือความปลอดภัยก่อนใช้งาน';
const FR = 'Attention : veuillez lire le guide de sécurité avant de utiliser cet appareil dans la maison';
const DE = 'Warnung: Bitte lesen Sie die Sicherheitsanleitung und stellen Sie sicher, dass das Gerät ausgeschaltet ist';

/* 核心回報情境：目標俄文 */
ok(A.isTranslatable(ZH, 'ru'), '目標俄文：中文段落要翻');
ok(A.isTranslatable(EN, 'ru'), '目標俄文：英文段落要翻');
ok(!A.isTranslatable(RU, 'ru'), '目標俄文：已是俄文才跳過');
ok(A.isTranslatable(ZH, '俄文'), '目標可用顯示名稱「俄文」');

/* 目標繁中維持舊行為，且俄文原文現在翻得動 */
ok(!A.isTranslatable(ZH, 'zh-TW'), '目標繁中：中文段落跳過');
ok(A.isTranslatable(EN, 'zh-TW'), '目標繁中：英文段落要翻');
ok(A.isTranslatable(RU, 'zh-TW'), '目標繁中：俄文段落要翻');
ok(!A.isTranslatable(ZH), '沒給目標語言時預設繁中（舊呼叫相容）');
ok(A.isTranslatable(EN), '沒給目標語言時英文要翻');

/* 其他目標語言 */
ok(A.isTranslatable(ZH, 'en'), '目標英文：中文段落要翻');
ok(!A.isTranslatable(EN, 'en'), '目標英文：已是英文跳過');
ok(A.isTranslatable(EN, 'fr'), '目標法文：英文段落要翻');
ok(!A.isTranslatable(FR, 'fr'), '目標法文：已是法文跳過');
ok(!A.isTranslatable(DE, 'de'), '目標德文：已是德文跳過');
ok(A.isTranslatable(ZH, 'ja'), '目標日文：純中文段落要翻');
ok(!A.isTranslatable(JA, 'ja'), '目標日文：已是日文（假名）跳過');
ok(A.isTranslatable(JA, 'zh-TW'), '目標繁中：日文段落要翻');
ok(!A.isTranslatable(KO, 'ko'), '目標韓文：已是韓文跳過');
ok(A.isTranslatable(KO, 'ru'), '目標俄文：韓文段落要翻');
ok(!A.isTranslatable(TH, 'th'), '目標泰文：已是泰文跳過');
ok(A.isTranslatable(TH, 'ru'), '目標俄文：泰文段落要翻');
ok(A.isTranslatable(RU, 'en'), '目標英文：俄文段落要翻');

/* 混合段落：主要文字已是目標才跳過 */
ok(!A.isTranslatable('警告：請閱讀 Skydio 安全指南與操作手冊內容說明', 'zh-TW'),
  '中英混合以中文為主、目標繁中跳過');
ok(A.isTranslatable('警告：請閱讀 Skydio 安全指南與操作手冊內容說明', 'ru'),
  '中英混合、目標俄文要翻');

/* 數字/網址任何目標都不翻 */
for (const lang of ['zh-TW', 'ru', 'en']) {
  ok(!A.isTranslatable('2026-12-24  1,234.50', lang), '純數字不翻（' + lang + '）');
  ok(!A.isTranslatable('https://example.com/a', lang), '網址不翻（' + lang + '）');
}

/* 錯誤訊息依目標語言，不再一律「已是中文」 */
const ruMsg = A.emptyTranslateMessage('ru', 0);
ok(ruMsg.includes('可能已是俄文') && !ruMsg.includes('中文'),
  '目標俄文空段落訊息講俄文：' + ruMsg);
const ruOcr = A.emptyTranslateMessage('ru', 2);
ok(ruOcr.includes('OCR') && ruOcr.includes('俄文'),
  '目標俄文無文字層訊息含 OCR 與俄文');
ok(A.emptyTranslateMessage('zh-TW', 0).includes('可能已是繁體中文'),
  '目標繁中空段落訊息講繁體中文');
ok(A.emptyTranslateMessage('en', 0).includes('可能已是英文'),
  '目標英文空段落訊息講英文');

/* 介面接線：收集段落帶目前選單語言、切換語言清舊預覽 */
const agentUi = fs.readFileSync(
  path.join(__dirname, '../src/renderer/agent.js'), 'utf8');
ok(agentUi.includes('collectSegments(scope, langCode)'),
  '產生預覽時把目前目標語言傳入段落收集');
ok(agentUi.includes('Core.isTranslatable(text, targetLang)'),
  '段落篩選用目標語言判斷');
ok(agentUi.includes('Core.emptyTranslateMessage(langCode, noTextPages)'),
  '空段落錯誤訊息依目標語言');
ok(!agentUi.includes('可能已是中文'),
  '介面不再寫死「可能已是中文」');
ok(agentUi.includes("$('#ai-tr-lang').addEventListener('change'") &&
   agentUi.includes('段落會依新語言重新篩選'),
  '切換目標語言清掉舊預覽並提示重新篩選');

console.log('translate-target-lang-test: ' + passed + ' passed');
