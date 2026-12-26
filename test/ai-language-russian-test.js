/* #152 AI 語言選單加入俄文：三處（總結/翻譯目標語言、AI 對話回覆語言、
   翻譯取代「譯成」）共用同一份清單且含俄文；選俄文時提示詞明確要求俄文。
   純邏輯＋原始碼接線檢查，不需模型/網路。 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Llm = require('../src/llm-core.js');
const V8 = require('../src/v8-core.js');
const Agent = require('../src/agent-core.js');

let passed = 0;
function ok(cond, name) { assert(cond, name); passed++; console.log('ok -', name); }

/* 共用清單含俄文、代碼不重複 */
const codes = Llm.LANGUAGES.map(([c]) => c);
ok(codes.includes('ru'), '共用語言清單含俄文代碼 ru');
ok(Llm.languageLabel('ru') === '俄文', 'ru 顯示名稱為俄文');
ok(new Set(codes).size === codes.length, '語言代碼無重複');

/* 偏好設定「總結/翻譯目標語言」與共用清單完全一致（防日後漂移） */
let prefLang = null;
for (const cat of V8.PREF_CATEGORIES)
  for (const s of cat.settings)
    if (s.key === 'llmTargetLang') prefLang = s;
ok(!!prefLang, '偏好設定有總結/翻譯目標語言欄位');
assert.deepStrictEqual(prefLang.options, Llm.LANGUAGES,
  '偏好設定語言選項與共用清單一致');
passed++; console.log('ok - 偏好設定語言選項與共用清單一致（含俄文）');

/* 選俄文時三種提示詞都要求俄文輸出 */
ok(Llm.summarizeMessages('內容', 0, 1, 'ru')[0].content.includes('用俄文'),
  '總結提示詞要求俄文');
ok(Llm.translateMessages('Hello', 'ru')[0].content.includes('翻譯成俄文'),
  '翻譯提示詞要求俄文');
ok(Llm.buildChatMessages([{ role: 'user', content: '你好' }], '', 'ru')
  .messages[0].content.includes('用俄文回答'), 'AI 對話提示詞要求俄文回覆');

/* 設定正規化保留 ru（總結/翻譯與對話各自欄位） */
const cfg = Llm.normalizeConfig({ llmTargetLang: 'ru', llmChatLang: 'ru' });
ok(cfg.targetLang === 'ru' && cfg.chatLang === 'ru', '設定可保存俄文選擇');

/* 翻譯取代：俄文提示詞不帶台灣用語/中英對照，繁中預設不變 */
const ruPrompt = Agent.buildTranslateMessages(
  [{ id: 'p1b0', text: 'Warning' }], Llm.languageLabel('ru'))[0].content;
ok(ruPrompt.includes('翻譯成俄文') && ruPrompt.includes('譯文只用俄文'),
  '翻譯取代俄文提示詞要求只用俄文');
ok(!ruPrompt.includes('台灣慣用') && !ruPrompt.includes('中英對照'),
  '翻譯取代俄文提示詞不混台灣用語/中英對照要求');
const zhPrompt = Agent.buildTranslateMessages(
  [{ id: 'p1b0', text: 'Warning' }])[0].content;
ok(zhPrompt.includes('台灣慣用') && zhPrompt.includes('translations'),
  '翻譯取代繁中預設提示詞不變');

/* 介面接線：三處選單都由共用清單產生（原始碼檢查，防寫死漂移） */
const v10 = fs.readFileSync(path.join(__dirname, '../src/renderer/v10.js'), 'utf8');
ok((v10.match(/Llm\.LANGUAGES\.map/g) || []).length >= 2 &&
   v10.includes('id="ai-lang"') && v10.includes('id="ai-chat-lang"'),
  '總結/翻譯與 AI 對話選單由共用清單產生');
const agentUi = fs.readFileSync(
  path.join(__dirname, '../src/renderer/agent.js'), 'utf8');
ok(agentUi.includes('window.LlmCore.LANGUAGES.map') &&
   agentUi.includes('id="ai-tr-lang"'),
  '翻譯取代「譯成」選單由共用清單產生（與其他兩處一致補齊）');
ok(agentUi.includes("const langCode = $('#ai-tr-lang').value") &&
   agentUi.includes('languageLabel(langCode)'),
  '翻譯取代把選單代碼轉語言名稱送提示詞');

console.log('ai-language-russian-test: ' + passed + ' passed');
