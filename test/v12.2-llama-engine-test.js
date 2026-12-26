/* v12.2：內建 llama.cpp 第三引擎 mock llama-server 測試。
   總結/翻譯/對話都走 /v1/chat/completions SSE；驗證/錯誤提示/偏好選項。 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const Llm = require('../src/llm-core.js');
const LlmNode = require('../src/llm-node.js');
const V8 = require('../src/v8-core.js');
let passed = 0;
function ok(c, n) { assert(c, n); passed++; console.log('ok -', n); }
(async () => {
  const cfg0 = Llm.normalizeConfig({ llmEngine: 'llama', llmLlamaModel: 'm.gguf' });
  ok(cfg0.engine === 'llama' && cfg0.llamaUrl === 'http://localhost:8080/v1', 'llama 引擎正規化');
  ok(Llm.validateConfig(cfg0) === null, 'llama 設定驗證通過');
  ok(/尚未選擇 llama/.test(Llm.validateConfig(Llm.normalizeConfig({ llmEngine: 'llama' }))), '未選模型提示引導');
  ok(Llm.chatEndpoint(cfg0) === 'http://localhost:8080/v1/chat/completions', 'llama endpoint /v1');
  const ai = V8.PREF_CATEGORIES.find(c => c.id === 'ai');
  const eng = ai.settings.find(s => s.key === 'llmEngine');
  ok(eng.options.map(o => o[0]).join(',') === 'llama,ollama,api', '偏好引擎三選一');
  const v10 = fs.readFileSync(path.join(__dirname, '../src/renderer/v10.js'), 'utf8');
  ok(v10.includes('id="ai-engine"') && v10.includes('啟動 llama.cpp') && v10.includes('ai-llama-model'), 'AI 面板引擎選單+模型+啟動');

  const requests = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', d => body += d);
    req.on('end', () => {
      requests.push({ url: req.url, body: JSON.parse(body) });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'llama回覆' } }] }) + '\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  const cfg = Llm.normalizeConfig({ llmEngine: 'llama', llmLlamaUrl: base, llmLlamaModel: 'm.gguf' });
  const chat = (m, o) => LlmNode.chat(cfg, m, o);
  const s = await Llm.summarize('測試文件內容，關於 llama。', cfg, chat);
  ok(s.text.includes('llama回覆'), '總結走 llama-server');
  const tr = await Llm.translate('原文一段。', cfg, chat);
  ok(tr.text.includes('llama回覆'), '翻譯走 llama-server');
  const msgs = Llm.buildChatMessages([{ role: 'user', content: '重點?' }], '文件內容', 'zh-TW').messages;
  const r = await chat(msgs, {});
  ok(r.text.includes('llama回覆'), '對話走 llama-server');
  ok(requests.length === 3 && requests.every(x => x.url === '/v1/chat/completions' && x.body.model === 'm.gguf'), '三功能皆 /v1 且模型正確');
  server.close();
  const dead = Llm.normalizeConfig({ llmEngine: 'llama', llmLlamaUrl: 'http://127.0.0.1:1/v1', llmLlamaModel: 'm.gguf' });
  let err = null;
  try { await LlmNode.chat(dead, [{ role: 'user', content: 'hi' }]); } catch (e) { err = e; }
  ok(err && /啟動 llama\.cpp/.test(err.message) && /VC\+\+/.test(err.message), '未啟動錯誤提示含啟動與 VC++ 指引');
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const ux = fs.readFileSync(path.join(__dirname, '../src/renderer/ux.js'), 'utf8');
  ok(html.includes('data-tool="editimage"'), '編輯既有圖片獨立工具');
  ok(ux.includes("B.tool === 'editimage'") && ux.includes('ImageEditor.open'), '點圖片開啟圖片編輯器');
  ok(app.indexOf('擷取頁面圖片（第') < app.indexOf('chooseFolder', app.indexOf('extractImages')), '擷取先出清單選項才選資料夾');
  ok(app.includes("'imageedit', 'signature'"), '替換圖片支援既有圖片');
  ok(app.includes('thumb-size') && app.includes('rotateCCW') && app.includes('Ctrl+滾輪'), '縮圖縮放與旋轉按鈕');
  const PDFLib2 = require('@cantoo/pdf-lib'); const { PDFDocument } = PDFLib2;
  const ExportCore = require('../src/export-core.js');
  const src = await PDFDocument.create(); src.addPage([200, 300]);
  const srcBytes = await src.save();
  const out = await ExportCore.buildPdf({ PDFLib: PDFLib2, fontkit: require('@cantoo/fontkit'), fontBytes: fs.readFileSync(path.join(__dirname, '../assets/NotoSansTC-Regular.otf')),
    sources: [srcBytes], pages: [{ src: 0, srcIndex: 0, rot: 90, anns: [] }], formValues: {} });
  const reopened = await PDFDocument.load(out.bytes || out);
  ok(reopened.getPage(0).getRotation().angle === 90, '旋轉90度存檔重開保留');
  ok(app.includes('__setArrowStyle') && app.includes("'ie-arrow-style'") && app.includes('a.arrowStyle = v'), '箭頭四路徑同步即時套用');
  const MM = require('../src/model-manager.js');
  ok(MM.isMmproj('mmproj-F16.gguf') && !MM.isMmproj('model.gguf'), 'mmproj 辨識');
  ok(MM.findMmprojPair([{name:'mmproj-Q8.gguf'},{name:'mmproj-F16.gguf'}], 'm.gguf').name === 'mmproj-F16.gguf', '配對優先 F16');
  ok(MM.findMmprojPair([{name:'m.gguf'}], 'm.gguf') === null, '無配對回 null 明確提示');
  ok(MM.buildLlamaArgs('/x/m.gguf', 8080, '/x/mmproj.gguf').join(' ').includes('--mmproj /x/mmproj.gguf'), '啟動帶 --mmproj');
  ok(MM.isDflash('dflash-Muse-Glimmer-1.5-30B-Q8_0.gguf') && MM.isAuxModel('dflash/x.gguf')
    && !MM.isAuxModel('Muse-Glimmer-1.5-30B-UD-IQ2_M.gguf'), 'dflash 輔助檔辨識');
  const shotFiles = [
    {name:'mmproj-Muse-Glimmer-1.5-30B-Q4_K_M.gguf',size:1.5e9},
    {name:'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf',size:1.8e9},
    {name:'dflash/dflash-Muse-Glimmer-1.5-30B-Q8_0.gguf',size:2.8e9},
    {name:'dflash-Muse-Glimmer-1.5-30B-Q8_0.gguf',size:2.8e9},
    {name:'Muse-Glimmer-1.5-30B-Q4_K_M.gguf',size:17e9}];
  ok(MM.findDflashPair(shotFiles,'Muse-Glimmer-1.5-30B-Q4_K_M.gguf').name
    === 'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf', 'dflash 同量化配對');
  ok(MM.findMmprojPair(shotFiles,'Muse-Glimmer-1.5-30B-Q4_K_M.gguf').name
    === 'mmproj-Muse-Glimmer-1.5-30B-Q4_K_M.gguf', 'mmproj 同量化配對');
  ok(MM.isMtpAux('mtp-Qwen3.6-27B-Q4_K_M.gguf') && !MM.isAuxModel('Qwen3.6-27B-MTP-Q4_K_M.gguf')
    && MM.hasBuiltinMtp('Qwen3.6-27B-MTP-Q4_K_M.gguf'), 'MTP 輔助檔/內建辨識');
  ok(MM.findMtpPair([{name:'mtp-m-Q8_0.gguf'},{name:'mtp-m-Q4_K_M.gguf'}],'m-Q4_K_M.gguf').name
    === 'mtp-m-Q4_K_M.gguf', 'MTP 同量化配對');
  const auxDir = fs.mkdtempSync(path.join(require('os').tmpdir(),'aux-'));
  for (const n of ['m-Q4_K_M.gguf','mmproj-m-Q4_K_M.gguf','dflash-m-Q4_K_M.gguf','mtp-m-Q4_K_M.gguf']) {
    const fd = fs.openSync(path.join(auxDir,n),'w');
    fs.ftruncateSync(fd, 60*1024*1024); fs.closeSync(fd);
  }
  /* #168 輔助檔使用者自行挑選，不自動配對 */
  const unchosen = MM.buildLlamaArgs(path.join(auxDir,'m-Q4_K_M.gguf'),8080,null,{device:'gpu',gpuIndex:0,gpuLayers:999}).join(' ');
  ok(!unchosen.includes('--mmproj') && !unchosen.includes('--model-draft'),
    '未挑選不自動配對 mmproj/dflash');
  const gpuArgs = MM.buildLlamaArgs(path.join(auxDir,'m-Q4_K_M.gguf'),8080,
    path.join(auxDir,'mmproj-m-Q4_K_M.gguf'),{device:'gpu',gpuIndex:0,gpuLayers:999},
    path.join(auxDir,'dflash-m-Q4_K_M.gguf')).join(' ');
  ok(gpuArgs.includes('--mmproj') && gpuArgs.includes('--model-draft')
    && gpuArgs.includes('--spec-type draft-dflash') && gpuArgs.includes('--spec-draft-ngl 999'),
    '挑選 mmproj+dflash GPU 加速帶入');
  const mtpArgs = MM.buildLlamaArgs(path.join(auxDir,'m-Q4_K_M.gguf'),8080,null,{device:'cpu'},
    path.join(auxDir,'mtp-m-Q4_K_M.gguf')).join(' ');
  ok(mtpArgs.includes('mtp-m-Q4_K_M.gguf') && mtpArgs.includes('--spec-type draft-mtp')
    && mtpArgs.includes('--spec-draft-ngl 0'), '挑選 MTP 輔助檔帶入');
  const builtinArgs = MM.buildLlamaArgs(path.join(auxDir,'m-MTP-Q4_K_M.gguf'),8080,false,{device:'cpu'},false).join(' ');
  ok(!builtinArgs.includes('draft-mtp'), '停用加速不帶 MTP');
  fs.writeFileSync(path.join(auxDir,'m-MTP-Q4_K_M.gguf'),'x');
  const emptyDir = fs.mkdtempSync(path.join(require('os').tmpdir(),'aux2-'));
  fs.writeFileSync(path.join(emptyDir,'m-MTP-Q4_K_M.gguf'),'x');
  ok(!MM.buildLlamaArgs(path.join(emptyDir,'m-MTP-Q4_K_M.gguf'),8080,null,{device:'cpu'}).join(' ')
    .includes('--spec-type draft-mtp'), '內建 MTP 未挑選不啟用');
  ok(MM.buildLlamaArgs(path.join(emptyDir,'m-MTP-Q4_K_M.gguf'),8080,null,{device:'cpu'},'__builtin__').join(' ')
    .includes('--spec-type draft-mtp'), '內建 MTP 挑選後啟用');
  const mmr = fs.readFileSync(path.join(__dirname, '../src/renderer/model-manager.js'), 'utf8');
  ok(mmr.includes('data-stop-model') && mmr.includes('運行中・埠') && mmr.includes('切換啟動'), '模型清單停止/狀態/切換');
  console.log('v12.2 llama engine: ' + passed + ' passed');
})().catch(e => { console.error(e); process.exit(1); });
