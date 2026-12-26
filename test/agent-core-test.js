/* #55 AI Agent 第一期＋第二期翻譯取代：白名單 schema 驗證/解析/描述/提示。 */
const A = require('../src/agent-core.js');
let pass = 0, fail = 0;
const check = (n, ok, d) => { ok ? pass++ : fail++;
  console.log((ok ? 'PASS ' : 'FAIL ') + n + (d ? ' — ' + d : '')); };
const V = (plan, pc = 10) => A.validatePlan(plan, { pageCount: pc });

check('合法計畫通過', V({ summary: 'x', actions: [
  { action: 'add_highlight', query: '警告' },
  { action: 'add_bookmark', page: 3, title: '保固', depth: 0 },
  { action: 'goto_page', page: 1 }] }).ok);
check('未知動作拒絕', !V({ actions: [{ action: 'delete_page', page: 1 }] }).ok);
check('未知欄位拒絕', !V({ actions: [{ action: 'goto_page', page: 1, script: 'x' }] }).ok);
check('未知頂層欄位拒絕', !V({ actions: [{ action: 'search', query: 'a' }], run: 1 }).ok);
check('頁碼超範圍拒絕', !V({ actions: [{ action: 'goto_page', page: 11 }] }).ok);
check('頁碼非整數拒絕', !V({ actions: [{ action: 'goto_page', page: 1.5 }] }).ok);
check('缺必填拒絕', !V({ actions: [{ action: 'add_note', page: 1 }] }).ok);
check('空 actions 拒絕', !V({ actions: [] }).ok);
check('過多 actions 拒絕', !V({ actions:
  Array.from({ length: 51 }, () => ({ action: 'search', query: 'a' })) }).ok);
check('壞顏色拒絕', !V({ actions: [{ action: 'add_note', page: 1, text: 't', color: 'red' }] }).ok);
check('整批拒絕不留半套', V({ actions: [
  { action: 'search', query: 'a' }, { action: 'nope' }] }).actions.length === 0);
check('parsePlan 圍欄', A.parsePlan('說明\n```json\n{"actions":[]}\n```').actions.length === 0);
check('parsePlan 前後文字', !!A.parsePlan('好的 {"actions":[{"action":"search","query":"x"}]} 完成'));
let threw = false; try { A.parsePlan('沒有 JSON'); } catch (e) { threw = true; }
check('parsePlan 無 JSON 拋錯', threw);
check('describe', A.describeAction({ action: 'add_bookmark', page: 3, title: '保固' })
  .includes('第 3 頁'));
/* AI 書籤預覽：名稱/頁數/階層顯示與正規化（#88） */
const bmDesc = A.describeAction({ action: 'add_bookmark', page: 5, title: '1.1 安全', depth: 1 });
check('書籤預覽含名稱頁數階層', bmDesc.includes('1.1 安全') &&
  bmDesc.includes('第 5 頁') && bmDesc.includes('第 2 層'), bmDesc);
const bmNorm = V({ actions: [
  { action: 'add_bookmark', page: 1, title: '  第一章\n總則 ', depth: 3 },
  { action: 'add_bookmark', page: 2, title: '1.1 範圍', depth: 4 },
  { action: 'add_bookmark', page: 3, title: '1.1.1 細節' },
  { action: 'add_bookmark', page: 4, title: '第二章', depth: 0 }] });
check('書籤階層跳級正規化', bmNorm.ok &&
  bmNorm.actions.map(a => a.depth).join() === '0,1,0,0',
  JSON.stringify(bmNorm.actions.map(a => a.depth)));
check('書籤名稱壓空白', bmNorm.actions[0].title === '第一章 總則');
const msgs = A.buildMessages('標記警告', { name: 'a.pdf', pageCount: 5, currentPage: 2, context: '內容' });
check('prompt 含 schema 與頁數', msgs[0].content.includes('add_highlight') &&
  msgs[1].content.includes('共 5 頁'));
check('repair 帶錯誤', A.repairMessages(msgs, '{}', ['頁碼錯誤'])[3].content.includes('頁碼錯誤'));
check('mutating 標記', A.ACTIONS.add_note.mutating && !A.ACTIONS.search.mutating);

/* 第二期翻譯取代 */
check('英文可翻', A.isTranslatable('Warning: read the safety guide'));
check('純數字不翻', !A.isTranslatable('2026-12-24  1,234.50'));
check('已中文不翻', !A.isTranslatable('警告：請閱讀安全指南'));
check('網址不翻', !A.isTranslatable('https://example.com/a'));
const segs = Array.from({length:45},(_,i)=>({id:'s'+i,text:'Segment number '+i+' text'}));
const chunks = A.chunkSegments(segs, 3000, 20);
check('切批段數', chunks.length===3 && chunks[0].length===20);
const tm = A.buildTranslateMessages([{id:'p1b0',text:'Warning'}]);
check('翻譯 prompt 台灣用語+JSON', tm[0].content.includes('台灣') && tm[0].content.includes('translations'));
const pr = A.parseTranslations('{"translations":[{"id":"p1b0","text":"警告"}]}', ['p1b0','p1b1']);
check('譯文解析+漏段', pr.translations.p1b0==='警告' && pr.missing[0]==='p1b1');
/* 小模型容錯：未知 id 依序補位、重複保留第一筆、空譯文算漏段，
   都不整批失敗（wang 回報小模型一直未知段落 id 失敗） */
const unk = A.parseTranslations('{"translations":[{"id":"x","text":"y"}]}',['p1b0']);
check('未知 id 自動補位不整批失敗', unk.translations.p1b0==='y' && unk.repaired===1);
const dup = A.parseTranslations('{"translations":[{"id":"p1b0","text":"a"},{"id":"p1b0","text":"b"}]}',['p1b0']);
check('重複 id 保留第一筆', dup.translations.p1b0==='a');
const emp = A.parseTranslations('{"translations":[{"id":"p1b0","text":"  "},{"id":"p1b1","text":"乙"}]}',['p1b0','p1b1']);
check('空譯文算漏段不整批失敗', emp.missing[0]==='p1b0' && emp.translations.p1b1==='乙');
check('方括號 id 對位', A.parseTranslations('{"translations":[{"id":"[p1b0]","text":"甲"}]}',['p1b0']).translations.p1b0==='甲');
check('數字序號 id 對位', A.parseTranslations('{"translations":[{"id":1,"text":"甲"},{"id":"2","text":"乙"}]}',['p1b0','p1b1']).translations.p1b1==='乙');
check('對照表根層', A.parseTranslations('{"p1b0":"甲"}',['p1b0']).translations.p1b0==='甲');
check('單段純文字救援', A.parseTranslations('警告：請閱讀',['p1b0']).translations.p1b0==='警告：請閱讀');
check('純文字逐行救援', A.parseTranslations('[p1b0] 甲\n[p1b1] 乙',['p1b0','p1b1']).translations.p1b1==='乙');
let garbage=false; try{ A.parseTranslations('抱歉無法翻譯',['p1b0','p1b1']); }catch(e){ garbage=/逐段重送/.test(e.message); }
check('完全救不到才白話錯誤', garbage);
check('短譯文不縮字', A.fitFontSize(14,'警告',200,20)===14);
check('長譯文縮字塞入', A.fitFontSize(14,'警告：請務必閱讀安全與操作指南的所有內容說明',200,20)<14);
check('字級下限 6', A.fitFontSize(14,'字'.repeat(500),100,15)>=6);
/* 清單逐項拆段（wang：翻譯取代清單擠段落換行亂） */
const listBlk={x:60,y:623,w:400,h:89,fontSize:12,lineHeight:1.5,lines:[
 {x:60,y:700,w:300,size:12,text:'1. Check the battery level'},
 {x:60,y:682,w:280,size:12,text:'2. Inspect propellers for damage'},
 {x:78,y:664,w:200,size:12,text:'and replace if cracked'},
 {x:60,y:646,w:320,size:12,text:'3. Calibrate the compass'}]};
const parts=A.splitTranslateBlock(listBlk);
check('清單逐項拆 3 項（續行併入）', parts && parts.length===3 && parts[1].text.includes('replace'));
check('清單項原位置/欄寬/行距', parts && parts[0].x===60 && parts[0].w===400 &&
  Math.abs(parts[0].y+parts[0].h-712)<0.01 && parts[0].lineHeight===1.5);
check('清單項不重疊', parts && parts[0].y>=parts[1].y+parts[1].h-1 &&
  parts[1].y>=parts[2].y+parts[2].h-1);
const paraBlk={x:60,y:641,w:400,h:71,fontSize:12,lineHeight:1.5,lines:[
 {x:60,y:700,w:398,size:12,text:'This paragraph wraps across the full column width and'},
 {x:60,y:682,w:395,size:12,text:'continues on the next line with more explanation and'},
 {x:60,y:664,w:180,size:12,text:'ends here.'}]};
check('一般段落不拆', A.splitTranslateBlock(paraBlk)===null);
check('顯式換行計入字級配框', A.fitFontSize(12,'第一行文字\n第二行文字\n第三行文字',400,18,1.5)<12);
check('翻譯 prompt 保留清單編號', A.buildTranslateMessages([{id:'p1b0s0',text:'1. Check'}])[0]
  .content.includes('清單'));

check('本機容錯三句：跳頁', A.localPlan('跳到第 3 頁',10).actions[0].action==='goto_page');
check('本機容錯三句：搜尋', A.localPlan('搜尋螺旋槳',10).actions[0].query==='螺旋槳');
check('本機容錯三句：螢光', A.localPlan('把螺旋槳的地方都螢光標記',10).actions[0].action==='add_highlight');

/* wang 截圖：整份譯俄文後半中文殘留被計入已取代、□亂碼、重疊 */
check('俄文譯文照抄中文被拒', !A.validateTranslation(
  '區間3168（潮州 → 后里）09:14', '區間3168（潮州 → 后里）09:14', 'ru').ok);
check('俄文譯文殘留中文被拒', !A.validateTranslation(
  '詳細資訊', 'Подробная информация 詳細資訊', 'ru').ok);
check('俄文正確譯文通過', A.validateTranslation(
  '區間3168（潮州 → 后里）', 'Линия 3168 (Чжау → Хоули)', 'ru').ok);
check('圖示亂碼清除', A.cleanTranslateText('□ 自強�(3000)116') === '自強 (3000)116');
const ruParse = A.parseTranslations(JSON.stringify({translations:[
  {id:'p1',text:'詳細資訊'},{id:'p2',text:'Подробная информация'}]}),
  [{id:'p1',text:'詳細資訊'},{id:'p2',text:'詳細資訊'}], 'ru');
check('殘留段算漏段不計成功', ruParse.missing.includes('p1') &&
  ruParse.translations.p2 && ruParse.rejected.p1);
check('嚴格重送提示要求音譯不留中文',
  A.buildTranslateMessages([{id:'p1',text:'潮州'}],'俄文',{strict:true})[0]
    .content.includes('不可留下中文漢字'));
check('送翻前清亂碼', !A.buildTranslateMessages(
  [{id:'p1',text:'□潮州'}],'俄文')[1].content.includes('□'));
check('俄文長詞塞框縮字', A.fitFontSize(12,
  'Подробная информация о расписании поездов', 180, 15, 1.3) < 12);
/* #193 wang 2026-12-26 截圖：單一「快」殘留佔比低被放行計入已取代 */
check('#193 單字快殘留被拒', !A.validateTranslation(
  '區間快3054（枋寮 → 新左營）',
  'Сегмент 快3054（Фанляо → СиньЦзяо）', 'ru').ok);
check('#193 時刻表列完整俄文無CJK通過', A.validateTranslation(
  '區間快3054（枋寮 → 新左營）',
  'Пригородный экспресс 3054 (Фанляо → Синьцзоин)', 'ru').ok);
check('#193 詳細資訊完整俄文通過', A.validateTranslation(
  '詳細資訊', 'Подробная информация', 'ru').ok);
check('#193 英文目標單字殘留被拒', !A.validateTranslation(
  '區間快3054（枋寮 → 新左營）',
  'Local Express 快3054 (Fangliao to Xinzuoying)', 'en').ok);
const ruParse193 = A.parseTranslations(JSON.stringify({translations:[
  {id:'p2b0',text:'Сегмент 快3054（Фанляо → СиньЦзяо）'},
  {id:'p2b1',text:'Подробная информация'}]}),
  [{id:'p2b0',text:'區間快3054（枋寮 → 新左營）'},
   {id:'p2b1',text:'詳細資訊'}], 'ru');
check('#193 單字殘留段算漏段不計成功', ruParse193.missing.includes('p2b0') &&
  ruParse193.translations.p2b1 && ruParse193.rejected.p2b0);
check('#193 單一中文字段落納入翻譯', A.isTranslatable('快', 'ru') === true);
check('#193 單字目標繁中不翻', A.isTranslatable('快', 'zh-tw') === false);
check('#193 混排俄文含中文納入重翻',
  A.isTranslatable('Сегмент 快3054（Фанляо → СиньЦзяо）', 'ru') === true);
check('#193 純俄文段落跳過',
  A.isTranslatable('Подробная информация о расписании', 'ru') === false);
check('#193 嚴格提示含車種站名範例',
  A.buildTranslateMessages([{id:'p1',text:'區間快3054'}],'俄文',{strict:true})[0]
    .content.includes('區間快3054'));
check('#193 一般提示也要求不留漢字',
  A.buildTranslateMessages([{id:'p1',text:'潮州'}],'俄文')[0]
    .content.includes('不可留下中文漢字（任何一個都不行）'));
console.log(pass + '/' + (pass + fail));
process.exit(fail ? 1 : 0);
