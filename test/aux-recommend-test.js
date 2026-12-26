/* 建議下載標註：系統標註建議視覺/加速模型，使用者自行挑選、不預勾 */
const assert=require('assert'),fs=require('fs');
let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('ok',m)};
const src=fs.readFileSync('src/renderer/model-manager.js','utf8');
ok(src.includes('★ 建議下載'), '下載確認框標註建議下載');
ok(src.includes('★ 建議・'), '已下載下拉標註建議');
ok(!/data-aux-dl[^>]*checked/.test(src), '建議不預勾，維持自行挑選');
ok(!src.includes('會自動配對下載') && !src.includes('啟動時會自動配對帶入'), '舊自動配對文案已移除');
/* 用 vm 載入 renderer 純函式驗證判定邏輯 */
const vm=require('vm');
const sandbox={window:{AppBridge:{esc:s=>String(s),store:{}},addEventListener(){}},document:{querySelector:()=>null,body:{}},MutationObserver:class{observe(){}},localStorage:{getItem:()=>null,setItem(){}},setInterval:()=>0,setTimeout:()=>0,console};
sandbox.window.window=sandbox.window; vm.createContext(sandbox);
try{ vm.runInContext(src,sandbox); }catch(e){ /* DOM 注入段可能失敗，函式已定義則繼續 */ }
const T=sandbox.window.ModelManagerUI && sandbox.window.ModelManagerUI._test;
ok(T && T.recommendedAux, 'recommendedAux 已匯出');
const main='gemma-4-E2B-it-Q4_K_M.gguf';
const files=[
 {name:'mmproj-gemma-4-E2B-F16.gguf',size:900e6},
 {name:'mmproj-gemma-4-E2B-Q8_0.gguf',size:500e6},
 {name:'dflash-gemma-4-E2B-Q4_K_M.gguf',size:800e6},
 {name:'dflash-gemma-4-E2B-Q8_0.gguf',size:3e6},
 {name:'mtp-draft-gemma-4-E2B-Q4_K_M.gguf',size:700e6}];
ok(T.recommendedAux(files,main,'mmproj').name.includes('F16'),'視覺建議 F16 mmproj');
ok(T.recommendedAux(files,main,'dflash').name.includes('Q4_K_M'),'加速建議同量化 Q4_K_M dflash');
ok(T.recommendedAux(files,main,'mtp').name.includes('mtp'),'MTP 建議判定');
ok(!T.recommendedAux([{name:'dflash-x-Q4_K_M.gguf',size:3e6}],main,'dflash'),'太小不標建議');
ok(T.isTinyAux({size:3e6}) && !T.isTinyAux({size:900e6}),'太小判定 50MB');
ok(/同量化|Q4_K_M|F16/.test(T.auxRecommendReason(files[2],main,'dflash')),'建議理由文字');
ok(T.recommendedAccel(files,main).name.includes('mtp'),'加速建議 MTP 優先於 DFlash');
ok(T.auxPriorityNote('mtp',true).includes('優先建議'),'MTP 標優先建議');
ok(T.auxPriorityNote('dflash',true).includes('備選') && T.auxPriorityNote('dflash',true).includes('二選一'),'DFlash 標備選二選一');
ok(T.auxPriorityNote('mmproj',true).includes('視覺'),'mmproj 標視覺建議');
ok(src.includes('name="mm-aux-check"') && !src.includes('不需手動選') && !src.includes('不可單獨下載'),'輔助檔可自行勾選下載');
ok(src.includes('data-mm-tab="recommend"') && src.includes('data-mm-tab="search"') &&
   src.includes('data-mm-pane="recommend"') && src.includes('data-mm-pane="search"'),'設定頁籤推薦/搜尋分開');
ok(src.includes("'★ 建議使用 ' + esc(recVision.name)") && src.includes("'★ 建議使用 ' + esc(recAccel.name)"),'我的模型視覺/加速都顯示建議');
ok(src.includes('gemma-4-E2B 為優先推薦') && !src.includes('Qwen2.5 等'),'推薦頁 gemma-4-E2B 優先');
const loraFile={name:'Muse-Glimmer-1.5-30B-LoRA.gguf',size:8.2e6};
ok(T.classifyModelFile(loraFile.name).auxType==='adapter','LoRA 分類為適配器');
ok(!T.isTinyAux(loraFile),'LoRA 小檔案不標太小不適用');
ok(T.modelFileNote(loraFile).includes('不會自動套用') && T.modelFileNote(loraFile).includes('自行挑選'),'LoRA 說明不自動套用');
ok(T.auxPriorityNote('adapter',false).includes('不會自動套用'),'LoRA 下載備註自行挑選');
ok(src.includes('data-aux-lora') && src.includes('loraPath: auxChoice(model).loraPath'),'我的模型 LoRA 自選並傳給啟動');
ok(src.includes("row('LoRA 模型', 'lora', 'lora'") &&
   src.includes('★ 建議使用 LoRA 模型') &&
   src.includes('尚無已下載的 LoRA'),
  'LoRA 列比照視覺/加速：LoRA 模型標籤、★建議說明、無 LoRA 仍顯示');
ok((src.match(/data-delete-aux/g)||[]).length>=2 && src.includes("data-aux-kind") && src.includes('auxOnly: true'),'視覺/加速/LoRA 選單後刪除單一檔案');
ok(src.includes('只刪除這個檔案，不刪主模型和其他輔助檔'),'刪除確認明說只刪單檔');
/* 補下載輔助檔新排版：分組卡片、★建議標籤、底部已勾選總計、不預勾 */
const dlHtml=T.auxDownloadHtml([
 {type:'mmproj',label:'視覺 mmproj',file:{name:'mmproj-Muse-Glimmer-1.5-30B-BF16.gguf',size:3.6e9},recommended:true,hasMtp:false,have:{}},
 {type:'dflash',label:'DFlash 草稿模型',file:{name:'dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf',size:1.8e9},recommended:true,hasMtp:false,have:null},
],{name:'Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf'});
ok(dlHtml.includes('視覺模型')&&dlHtml.includes('加速模型')&&dlHtml.includes('LoRA 模型'),'補下載依視覺/加速/LoRA分組');
ok((dlHtml.match(/aux-dl-card/g)||[]).length>=2&&dlHtml.includes('aux-dl-badge')&&dlHtml.includes('★ 建議下載'),'每項卡片列＋建議標籤');
ok(dlHtml.includes('目前無可用項目')&&dlHtml.includes('沒有可下載的 LoRA'),'無LoRA整組仍顯示說明');
ok(dlHtml.includes('data-aux-dl-summary')&&dlHtml.includes('已勾選 0 個'),'底部已勾選數量與總大小');
ok(!/data-aux-sup[^>]*checked/.test(dlHtml),'補下載不預勾自行挑選');
console.log('aux-recommend',n,'passed');
