/* 繁中 PDF 編輯器 #55 AI Agent 操作 PDF（第一期＋第二期翻譯取代）純邏輯核心。
   模型只產生 JSON 動作計畫；本檔負責白名單 schema 嚴格驗證，
   未知動作/欄位、型別錯誤、超出範圍一律拒絕，絕不執行模型給的程式碼。
   執行與預覽 UI 在 src/renderer/agent.js。 */
(function (global) {
  'use strict';
  var MAX_ACTIONS = 50;
  /* 白名單：action -> {fields:{name:[type,required]}, mutating, label} */
  var ACTIONS = {
    query:        { label: '查詢文件', mutating: false,
      fields: { page: ['page', false], question: ['text', false] } },
    search:       { label: '搜尋文字', mutating: false,
      fields: { query: ['text', true] } },
    goto_page:    { label: '跳到頁面', mutating: false,
      fields: { page: ['page', true] } },
    add_note:     { label: '加便箋註解', mutating: true,
      fields: { page: ['page', true], text: ['text', true],
        x: ['coord', false], y: ['coord', false], color: ['color', false] } },
    add_annotation: { label: '加文字註解', mutating: true,
      fields: { page: ['page', true], text: ['text', true],
        x: ['coord', false], y: ['coord', false], color: ['color', false] } },
    add_highlight: { label: '螢光標記文字', mutating: true,
      fields: { page: ['page', false], query: ['text', true],
        color: ['color', false] } },
    add_bookmark: { label: '加書籤', mutating: true,
      fields: { page: ['page', true], title: ['text', true],
        depth: ['depth', false] } }
  };
  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }
  function checkField(type, v, pageCount) {
    if (type === 'page')
      return Number.isInteger(v) && v >= 1 && v <= pageCount
        ? null : '頁碼須為 1–' + pageCount + ' 的整數';
    if (type === 'text')
      return typeof v === 'string' && v.trim().length >= 1 && v.length <= 2000
        ? null : '文字須為 1–2000 字字串';
    if (type === 'coord')
      return typeof v === 'number' && isFinite(v) && v >= 0 && v <= 5000
        ? null : '座標須為 0–5000 數字';
    if (type === 'color')
      return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)
        ? null : '顏色須為 #rrggbb';
    if (type === 'depth')
      return Number.isInteger(v) && v >= 0 && v <= 5
        ? null : '書籤層級須為 0–5 整數';
    return '未知欄位型別';
  }
  /* 驗證計畫；回 {ok, errors:[], actions:[正規化後]}。任一錯誤整批拒絕。 */
  function validatePlan(plan, opts) {
    var pageCount = (opts && opts.pageCount) || 0;
    var errors = [];
    if (!isPlainObject(plan)) return { ok: false, errors: ['計畫須為 JSON 物件'], actions: [] };
    Object.keys(plan).forEach(function (k) {
      if (k !== 'actions' && k !== 'summary') errors.push('未知頂層欄位：' + k);
    });
    if (plan.summary != null &&
        (typeof plan.summary !== 'string' || plan.summary.length > 500))
      errors.push('summary 須為 500 字內字串');
    if (!Array.isArray(plan.actions) || !plan.actions.length)
      errors.push('actions 須為非空陣列');
    else if (plan.actions.length > MAX_ACTIONS)
      errors.push('actions 最多 ' + MAX_ACTIONS + ' 項');
    var actions = [];
    (Array.isArray(plan.actions) ? plan.actions : []).forEach(function (a, i) {
      var at = '第 ' + (i + 1) + ' 項';
      if (!isPlainObject(a) || typeof a.action !== 'string' || !ACTIONS[a.action]) {
        errors.push(at + '：未知動作 ' + JSON.stringify(a && a.action)); return;
      }
      var spec = ACTIONS[a.action], out = { action: a.action }, bad = false;
      Object.keys(a).forEach(function (k) {
        if (k === 'action') return;
        if (!spec.fields[k]) { errors.push(at + '（' + a.action + '）：未知欄位 ' + k); bad = true; }
      });
      Object.keys(spec.fields).forEach(function (k) {
        var type = spec.fields[k][0], required = spec.fields[k][1];
        if (a[k] == null) {
          if (required) { errors.push(at + '（' + a.action + '）：缺必填欄位 ' + k); bad = true; }
          return;
        }
        var err = checkField(type, a[k], pageCount);
        if (err) { errors.push(at + '（' + a.action + '）欄位 ' + k + '：' + err); bad = true; }
        else out[k] = type === 'text' ? a[k].trim() : a[k];
      });
      if (!bad) actions.push(out);
    });
    /* AI 書籤預覽正規化（wang：名稱/頁數/階層要看得清、可修正）：
       名稱壓空白；depth 缺省=0；階層不可跳級（第一項至多第 1 層，
       之後至多比前一個書籤深一層），避免孤兒階層與大綱壞掉。
       預覽顯示與執行都用正規化後的值，所見即所得。 */
    var prevBmDepth = -1;
    actions.forEach(function (a) {
      if (a.action !== 'add_bookmark') return;
      a.title = String(a.title || '').replace(/\s+/g, ' ').trim();
      a.depth = Math.max(0, Math.min(a.depth || 0, prevBmDepth + 1));
      prevBmDepth = a.depth;
    });
    return { ok: !errors.length, errors: errors,
      actions: errors.length ? [] : actions,
      summary: typeof plan.summary === 'string' ? plan.summary : '' };
  }
  /* 從模型回覆擷取 JSON（容許 ```json 圍欄與前後說明文字） */
  function parsePlan(text) {
    var s = String(text || '');
    var m = s.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (m) s = m[1];
    var start = s.indexOf('{'), end = s.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('回覆中找不到 JSON 計畫');
    return JSON.parse(s.slice(start, end + 1));
  }
  /* 本機規則容錯計畫：模型回覆異常/undefined 時，常見三句指令仍可產生清單
     （跳頁/搜尋/螢光標記），白話說明，不讓使用者卡在 undefined。 */
  function localPlan(instruction, pageCount) {
    var s = String(instruction || '').trim();
    var actions = [];
    var pageM = s.match(/第\s*(\d+)\s*頁/);
    var page = pageM ? Math.max(1, Math.min(pageCount || 1, Number(pageM[1]))) : null;
    var quoted = s.match(/[「『"]([^」』"]+)[」』"]/);
    var kw = quoted ? quoted[1].trim() : '';
    if (!kw) {
      var m = s.match(/(?:把|將)(.+?)(?:的地方|的文字|都|全部|螢光|標記|高亮)/);
      if (m) kw = m[1].trim();
    }
    if (!kw) {
      var m2 = s.match(/(?:搜尋|尋找|找)(.+?)(?:並|，|。|$)/);
      if (m2) kw = m2[1].trim().replace(/的地方$/, '');
    }
    if (/螢光|高亮|標記/.test(s) && kw)
      actions.push({ action: 'add_highlight', query: kw });
    else if (/搜尋|尋找|找/.test(s) && kw)
      actions.push({ action: 'search', query: kw });
    if (/跳到|前往|去第|翻到/.test(s) && page)
      actions.push({ action: 'goto_page', page: page });
    if (!actions.length) return null;
    return { summary: '模型回覆異常，已用本機規則產生清單，請確認後執行。', actions: actions };
  }
  function describeAction(a) {
    var p = a.page ? '第 ' + a.page + ' 頁' : '';
    switch (a.action) {
      case 'query': return '查詢' + (p || '文件') + (a.question ? '：' + a.question : '');
      case 'search': return '搜尋「' + a.query + '」';
      case 'goto_page': return '跳到' + p;
      case 'add_note': return p + '加便箋：' + a.text;
      case 'add_annotation': return p + '加文字註解：' + a.text;
      case 'add_highlight': return (p || '全文件') + '螢光標記「' + a.query + '」';
      case 'add_bookmark': return '加書籤「' + a.title + '」— ' + p +
        '，階層：第 ' + ((a.depth || 0) + 1) + ' 層';
      default: return a.action;
    }
  }
  function schemaText(pageCount) {
    return [
      '可用動作（只能用這些，欄位不可多加）：',
      '- {"action":"query","page":頁碼(選填),"question":"問題(選填)"} 唯讀查詢',
      '- {"action":"search","query":"關鍵字"} 全文件搜尋',
      '- {"action":"goto_page","page":頁碼} 跳頁',
      '- {"action":"add_note","page":頁碼,"text":"便箋內容"}',
      '- {"action":"add_annotation","page":頁碼,"text":"註解文字"}',
      '- {"action":"add_highlight","query":"要標記的原文","page":頁碼(選填，省略=全文件)}',
      '- {"action":"add_bookmark","page":頁碼,"title":"書籤名稱","depth":0}',
      '書籤 depth 是階層：0=第 1 層（章）、1=第 2 層（節）、2=第 3 層；' +
        '子書籤緊接在父書籤後面，階層一次最多深一層，名稱用章節標題原文。',
      '頁碼為 1–' + pageCount + ' 整數（使用者看到的頁碼）。最多 ' + MAX_ACTIONS + ' 項。'
    ].join('\n');
  }
  function buildMessages(instruction, docInfo) {
    var system = '你是 PDF 編輯器的 AI Agent。依使用者指令與文件內容，' +
      '只輸出一個 JSON 物件：{"summary":"一句話說明","actions":[...]}，' +
      '不要輸出任何其他文字、不要寫程式碼。\n' + schemaText(docInfo.pageCount);
    var user = '文件：' + (docInfo.name || '未命名') + '，共 ' +
      docInfo.pageCount + ' 頁，目前在第 ' + docInfo.currentPage + ' 頁。\n' +
      (docInfo.context ? '文件內容（節錄）：\n' + docInfo.context + '\n\n' : '') +
      '指令：' + instruction;
    return [{ role: 'system', content: system }, { role: 'user', content: user }];
  }
  function repairMessages(messages, badReply, errors) {
    return messages.concat([
      { role: 'assistant', content: String(badReply || '').slice(0, 4000) },
      { role: 'user', content: '上面的計畫未通過驗證：' + errors.join('；') +
        '。請只輸出修正後的 JSON 物件，不要其他文字。' }
    ]);
  }

  /* ---------- 第二期：翻譯取代原文 ---------- */
  /* 目標語言正規化：接受語言代碼（ru、zh-TW…）或顯示名稱（俄文、
     繁體中文（台灣用語）…）；沒給或看不懂時維持舊預設繁體中文。 */
  var TRANSLATE_TARGET_LABELS = {
    'zh-tw': '繁體中文', 'zh-cn': '簡體中文', en: '英文', ja: '日文',
    ko: '韓文', vi: '越南文', th: '泰文', id: '印尼文', fr: '法文',
    de: '德文', es: '西班牙文', ru: '俄文'
  };
  function normalizeTranslateTarget(targetLang) {
    var s = String(targetLang || '').trim();
    if (!s) return 'zh-tw';
    var code = s.toLowerCase();
    if (TRANSLATE_TARGET_LABELS[code]) return code;
    for (var k in TRANSLATE_TARGET_LABELS)
      if (s.indexOf(TRANSLATE_TARGET_LABELS[k]) === 0) return k;
    if (s.indexOf('中文') >= 0) return 'zh-tw';
    return 'zh-tw';
  }
  /* 各文字系統字數：判斷段落「已經是目標語言」靠主要文字系統，
     不再寫死目標是中文（wang 回報：選俄文後中文段落全被跳過，
     還顯示「可能已是中文」）。 */
  var SCRIPT_RES = {
    han: /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g,
    kana: /[\u3040-\u30ff\uff66-\uff9d]/g,
    hangul: /[\u1100-\u11ff\uac00-\ud7af]/g,
    cyrillic: /[\u0400-\u04ff]/g,
    thai: /[\u0e00-\u0e7f]/g,
    latin: /[A-Za-z\u00c0-\u024f\u1e00-\u1eff]/g,
    other: /[\u0370-\u03ff\u0590-\u05ff\u0600-\u06ff\u0900-\u097f]/g
  };
  var TARGET_SCRIPT = {
    'zh-tw': 'han', 'zh-cn': 'han', ja: 'kana', ko: 'hangul',
    ru: 'cyrillic', th: 'thai', en: 'latin', vi: 'latin', id: 'latin',
    fr: 'latin', de: 'latin', es: 'latin'
  };
  /* 拉丁字母語言之間（英→法等）文字系統相同，靠常見虛詞粗分；
     分不出來時寧可送翻（模型會回近似原文），不誤跳過。 */
  var LATIN_STOPWORDS = {
    en: 'the and of to in is for with on are this that from or an be by not do does use using please if you your',
    fr: 'le les des du et est dans pour avec sur ne pas une aux ce cette par plus qui que au en un la de',
    de: 'der die das und ist den von mit sich des auf für im dem nicht ein eine als auch werden aus er sie es zu am',
    es: 'el los las una para con por del es que se su al lo como más pero sus ya este esta en un la de',
    id: 'yang dan di untuk dengan adalah ini itu dari pada tidak atau akan dalam anda juga dapat telah oleh',
    vi: 'và của là trong cho với các được người không để một những này khi có đã sẽ bị do'
  };
  function detectLatinLang(t) {
    if (/[ß]/.test(t)) return 'de';
    if (/[ñ¡¿]/.test(t)) return 'es';
    if ((t.match(/[ăâđêôơư]/gi) || []).length >= 2) return 'vi';
    var words = t.toLowerCase()
      .match(/[a-z\u00c0-\u024f\u1e00-\u1eff]+/g) || [];
    var scores = {}, best = '', bestScore = 0, second = 0;
    Object.keys(LATIN_STOPWORDS).forEach(function (code) {
      var set = LATIN_STOPWORDS[code].split(' ');
      var n = 0;
      words.forEach(function (w) { if (set.indexOf(w) >= 0) n++; });
      scores[code] = n;
      if (n > bestScore) { second = bestScore; bestScore = n; best = code; }
      else if (n > second) second = n;
    });
    return bestScore >= 2 && bestScore > second ? best : '';
  }
  /* 是否值得翻譯：依「目前目標語言」判斷。含字母、非純數字/符號/
     網址，且主要文字不是目標語言才翻。例：目標俄文時中文、英文
     段落都要翻，已是俄文才跳過；目標繁中時維持舊行為（中文跳過）。
     數字、日期、編號、網址本身不翻，避免把資料翻壞。 */
  function isTranslatable(text, targetLang) {
    var t = String(text || '').trim();
    var target0 = normalizeTranslateTarget(targetLang);
    /* #193 單一中文字（如時刻表車種欄拆出的「快」）也要翻；
       舊版 length<2 直接跳過，永遠漏譯。 */
    if (t.length < 2)
      return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(t) &&
        target0 !== 'zh-tw' && target0 !== 'zh-cn' && target0 !== 'ja';
    if (/^https?:\/\/\S+$/i.test(t)) return false;
    if (/^[\d\s.,:%+\-/()]+$/.test(t)) return false;
    var counts = {}, total = 0;
    Object.keys(SCRIPT_RES).forEach(function (k) {
      counts[k] = (t.match(SCRIPT_RES[k]) || []).length;
      total += counts[k];
    });
    if (!total) return false;
    var target = normalizeTranslateTarget(targetLang);
    var kanaShare = counts.kana / total;
    if (target === 'ja') {
      /* 日文＝假名＋漢字；純漢字（中文）沒有假名，要翻成日文 */
      if (kanaShare >= 0.1 && (counts.kana + counts.han) / total > 0.5)
        return false;
      return true;
    }
    if ((target === 'zh-tw' || target === 'zh-cn') && kanaShare >= 0.1)
      return true; // 日文段落翻成中文
    /* #193 混排殘留：已大部分是目標語言、但仍含漢字（如上一輪
       半譯的「Сегмент 快3054…」）仍要納入重翻，否則重跑也修不回。 */
    if (target !== 'zh-tw' && target !== 'zh-cn' && target !== 'ja' &&
        (counts.han >= 1 || counts.kana >= 1 ||
         (target !== 'ko' && counts.hangul >= 1)))
      return true;
    var script = TARGET_SCRIPT[target];
    if (counts[script] / total > 0.5) {
      if (script === 'latin')
        return detectLatinLang(t) !== target; // 已是目標拉丁語言才跳過
      return false; // 主要文字已是目標語言
    }
    return true;
  }
  /* 沒有可翻段落時的白話訊息：依目標語言講，不再一律說「已是中文」。 */
  function emptyTranslateMessage(targetLang, noTextPages) {
    var label = TRANSLATE_TARGET_LABELS[normalizeTranslateTarget(targetLang)];
    return noTextPages
      ? '範圍內沒有可翻譯的文字層（掃描件請先 OCR；或範圍內文字可能已是' +
        label + '）'
      : '範圍內沒有需要翻譯的段落（可能已是' + label + '）';
  }
  /* 圖示字元清理：PDF 圖示字型擷取常變 □/�/私用區字元，送翻與
     畫回譯文都會變亂碼壓住原彩色圖示；原文與譯文都先清掉。 */
  function cleanTranslateText(text) {
    return String(text || '')
      .replace(/[\u25a1\u25a0\ufffd\ufeff]/g, ' ')
      .replace(/[\ue000-\uf8ff]/g, ' ')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/ *\n */g, '\n').trim();
  }
  function scriptCounts(t) {
    var counts = {}, total = 0;
    Object.keys(SCRIPT_RES).forEach(function (k) {
      counts[k] = (String(t || '').match(SCRIPT_RES[k]) || []).length;
      total += counts[k];
    });
    counts.total = total;
    return counts;
  }
  /* 譯文品質檢查（wang 截圖：整份譯俄文顯示已取代 401 段，後半
     仍是中文）：小模型把原文照抄回來不能算成功。目標非中文時
     譯文殘留明顯中文、或幾乎照抄原文、或完全沒有目標文字系統，
     都判漏譯，交由呼叫端嚴格重送；仍失敗就未勾選標記，不假裝。 */
  function validateTranslation(orig, translated, targetLang) {
    var src = cleanTranslateText(orig);
    var out = cleanTranslateText(translated);
    if (!out) return { ok: false, reason: '譯文空白', text: out };
    var target = normalizeTranslateTarget(targetLang);
    var oc = scriptCounts(src), tc = scriptCounts(out);
    var norm = function (t) {
      return t.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
    };
    var ns = norm(src), no = norm(out);
    if (ns.length >= 4 && no === ns)
      return { ok: false, reason: '譯文幾乎照抄原文', text: out };
    /* #193 零容忍：wang 截圖「Сегмент 快3054…」單一「快」在長俄文
       列中佔比 <=5%，舊門檻（>=2 字或 >5%）放行計入已取代。
       目標非中文/非日文時，任一漢字即漏譯；假名（目標非日文）、
       諺文（目標非韓文）殘留同樣判漏譯，交嚴格重送。 */
    if (target !== 'zh-tw' && target !== 'zh-cn' && target !== 'ja') {
      if (tc.han >= 1 || tc.kana >= 1 ||
          (target !== 'ko' && tc.hangul >= 1))
        return { ok: false, reason: '譯文仍殘留中文', text: out };
    }
    if (target === 'ja' && oc.han >= 2 && tc.kana === 0 && tc.han >= 2)
      return { ok: false, reason: '譯文仍殘留中文（無假名）', text: out };
    var script = TARGET_SCRIPT[target];
    if (oc.total >= 2 && tc.total >= 2) {
      if (target === 'ja') {
        if ((tc.kana + tc.han) / tc.total < 0.3)
          return { ok: false, reason: '譯文不是日文', text: out };
      } else if (script === 'latin') {
        if (tc.latin / tc.total < 0.5)
          return { ok: false, reason: '譯文不是目標語言', text: out };
        var detected = detectLatinLang(out);
        if (detected && detected !== target && oc.latin / Math.max(1, oc.total) > 0.5)
          return { ok: false, reason: '譯文仍是原文語言', text: out };
      } else if (tc[script] / tc.total < 0.3) {
        return { ok: false, reason: '譯文不是目標語言', text: out };
      }
    }
    return { ok: true, reason: '', text: out };
  }
  /* 依字數/段數切批送模型，避免整份文件一次塞爆上下文 */
  function chunkSegments(segments, maxChars, maxCount) {
    maxChars = maxChars || 3000; maxCount = maxCount || 20;
    var chunks = [], cur = [], chars = 0;
    (segments || []).forEach(function (seg) {
      var len = String(seg.text || '').length;
      if (cur.length && (chars + len > maxChars || cur.length >= maxCount)) {
        chunks.push(cur); cur = []; chars = 0;
      }
      cur.push(seg); chars += len;
    });
    if (cur.length) chunks.push(cur);
    return chunks;
  }
  function buildTranslateMessages(segments, targetLang, opts) {
    var lang = targetLang || '繁體中文（台灣用語）';
    var firstId = segments.length ? segments[0].id : 'p1b0';
    /* #152：台灣用語/中英對照只適用繁中目標；選俄文等其他語言時
       明確要求譯文只用該語言，避免混入中文說明。 */
    var isZhTw = lang.indexOf('繁體中文') === 0;
    var system = '你是專業文件翻譯。把每段原文翻譯成' + lang + '，' +
      (isZhTw
        ? '用台灣慣用詞彙與標點，不要用中國大陸用語。'
        : '譯文只用' + lang + '，不要混入其他語言的說明。') +
      '保留數字、日期、金額、編號、型號與網址原樣；' +
      (isZhTw ? '' : '地名、站名、公司名、車種名（如區間快、自強、莒光）也要音譯或意譯成' +
        lang + '，譯文絕對不可留下中文漢字（任何一個都不行）；') +
      (isZhTw ? '介面按鈕/選單名稱用「中文（English）」中英對照。' : '') +
      '保留原文的清單符號/編號與換行，不要把多個清單項目併成一段。' +
      '只輸出一個 JSON 物件，格式範例：{"translations":[{"id":"' + firstId +
      '","text":"譯文"}]}。' +
      '每段都要回一筆，id 必須照抄原文前的方括號內容（例如 ' + firstId +
      '），不可改編號、不可新增段落、不要加說明、不要寫程式碼。' +
      (opts && opts.strict
        ? '上一輪有段落漏譯或殘留原文語言：這次每段都必須完整翻成' + lang +
          '，地名、站名、公司名也要音譯或意譯成' + lang +
          '，絕對不可照抄原文、不可留下中文漢字（任何一個都不行）（目標為中文時不可留下整段外文）。' +
          '車種與站名逐字處理：如「區間快3054（枋寮 → 新左營）」要整段譯成' + lang +
          '（車種音譯或意譯、站名音譯），「詳細資訊」等短標題也要完整譯出，不可半譯。'
        : '');
    var user = '共 ' + segments.length + ' 段，id 依序為：' +
      segments.map(function (seg) { return seg.id; }).join('、') + '\n\n' +
      segments.map(function (seg) {
        return '[' + seg.id + ']\n' +
          cleanTranslateText(seg.text).replace(/\s*\n\s*/g, ' ');
      }).join('\n\n');
    return [{ role: 'system', content: system }, { role: 'user', content: user }];
  }
  /* 小模型容錯解析（wang 回報：小模型一直「未知段落 id」整批失敗）：
     id 變形（[p1b0]/"p1 b0"/P1B0/數字序號/1.）自動對位；未知 id 的
     譯文依序補到漏掉的段落；重複保留第一筆；空/過長只算漏段；
     根層陣列、{id:譯文} 對照表、替代欄位名、純文字 [id] 譯文、
     單段純文字回覆都能救。只在完全救不到任何譯文時才丟白話錯誤，
     絕不因一筆 id 不對就整批拒絕。回 {translations, missing, repaired}。 */
  function normSegId(raw) {
    return String(raw == null ? '' : raw).trim()
      .replace(/^[\[\(【「"']+|[\]\)】」"',:：.。]+$/g, '')
      .replace(/[\s_-]+/g, '').toLowerCase();
  }
  function segTextOf(t) {
    if (typeof t === 'string') return t;
    if (!isPlainObject(t)) return '';
    var keys = ['text', 'translation', 'translated', 'content', 'value',
      'result', '譯文', '翻譯'];
    for (var i = 0; i < keys.length; i++)
      if (typeof t[keys[i]] === 'string') return t[keys[i]];
    return '';
  }
  function segIdOf(t) {
    if (!isPlainObject(t)) return '';
    var keys = ['id', 'segment', 'segmentId', 'segment_id', 'key', '段落', '編號'];
    for (var i = 0; i < keys.length; i++)
      if (t[keys[i]] != null && String(t[keys[i]]).trim()) return t[keys[i]];
    return '';
  }
  function parseTranslations(text, expectedIds, targetLang) {
    var segById = {};
    var expected = (expectedIds || []).map(function (x) {
      if (x && typeof x === 'object') { segById[x.id] = x; return x.id; }
      return x;
    });
    var byNorm = {};
    expected.forEach(function (id, i) {
      byNorm[normSegId(id)] = id;
      byNorm[String(i + 1)] = byNorm[String(i + 1)] || id; // 序號 1..N
      byNorm['s' + (i + 1)] = id;
    });
    var items = null;
    try {
      var obj = parsePlan(text);
      if (Array.isArray(obj)) items = obj;
      else if (isPlainObject(obj)) {
        if (Array.isArray(obj.translations)) items = obj.translations;
        else if (isPlainObject(obj.translations))
          items = Object.keys(obj.translations).map(function (k) {
            return { id: k, text: segTextOf(obj.translations[k]) };
          });
        else {
          var keys = Object.keys(obj).filter(function (k) {
            return typeof obj[k] === 'string';
          });
          if (keys.length) items = keys.map(function (k) {
            return { id: k, text: obj[k] };
          });
        }
      }
    } catch (e) { items = null; }
    if (!items) {
      /* 純文字救援：[id] 譯文 / id: 譯文 逐行；或單段直接整段當譯文 */
      var raw = String(text || '').trim()
        .replace(/```(?:json)?/g, '').trim();
      var lines = raw.split(/\n+/).map(function (l) { return l.trim(); })
        .filter(Boolean);
      var salvaged = [];
      lines.forEach(function (line) {
        var m = line.match(/^\[?([A-Za-z]?\d+(?:[bB]\d+)?)\]?\s*[:：.、)]\s*(.+)$/) ||
          line.match(/^\[([^\]]+)\]\s*(.+)$/);
        if (m && byNorm[normSegId(m[1])])
          salvaged.push({ id: m[1], text: m[2] });
      });
      if (salvaged.length) items = salvaged;
      else if (expected.length === 1 && raw && !/^\s*[\[{]/.test(raw))
        items = [{ id: expected[0], text: raw }];
      else items = [];
    }
    var out = {}, repaired = 0, orphans = [], rejected = {};
    items.forEach(function (t) {
      var txt = cleanTranslateText(segTextOf(t));
      if (!txt || txt.length > 8000) return; // 空/過長：算漏段，不整批失敗
      var id = byNorm[normSegId(segIdOf(t))];
      if (id && !out[id]) {
        var seg = segById[id];
        if (seg && targetLang) {
          var v = validateTranslation(seg.text || seg.orig || '', txt, targetLang);
          if (!v.ok) { rejected[id] = v.reason; return; }
          txt = v.text;
        }
        out[id] = txt; return;
      }
      if (id && out[id]) { repaired++; return; } // 重複：保留第一筆
      orphans.push(txt); // 未知 id：先收著，依序補漏段
    });
    var missing = expected.filter(function (id) { return !out[id]; });
    /* 未知 id 譯文依序補到漏段（小模型常自創編號但順序正確） */
    while (orphans.length && missing.length) {
      var candId = missing[0], candTxt = orphans.shift();
      var candSeg = segById[candId];
      if (candSeg && targetLang) {
        var cv = validateTranslation(candSeg.text || candSeg.orig || '', candTxt, targetLang);
        if (!cv.ok) { rejected[candId] = cv.reason; continue; }
        candTxt = cv.text;
      }
      out[missing.shift()] = candTxt;
      repaired++;
    }
    missing = expected.filter(function (id) { return !out[id]; });
    if (!Object.keys(out).length)
      throw new Error('模型這次沒有回傳可用的譯文（格式跑掉或內容空白）。' +
        '已自動改逐段重送；若仍失敗，請換大一點的模型或縮小翻譯範圍。');
    return { translations: out, missing: missing, repaired: repaired, rejected: rejected };
  }
  /* 譯文塞回原區塊的字級估算：中文字寬≈字級、半形≈0.55 字級。
     依區塊寬高估行數，必要時縮字級（下限 6），避免譯文溢出蓋到下文。 */
  function estimateWidth(text, size) {
    var w = 0;
    String(text || '').split('').forEach(function (ch) {
      if (/[\u3400-\u9fff\uff00-\uffef]/.test(ch)) w += size;
      else if (/[\u0400-\u04ff]/.test(ch))
        w += size * (/[A-Z\u0400-\u042f]/.test(ch) ? 0.74 : 0.62); // 西里爾較寬
      else if (/[A-Z]/.test(ch)) w += size * 0.68;
      else if (/[iljtf.,:;|']/.test(ch)) w += size * 0.32;
      else if (/\s/.test(ch)) w += size * 0.3;
      else w += size * 0.55;
    });
    return w;
  }
  function fitFontSize(origSize, translated, width, height, lineHeight) {
    var size = Math.max(6, origSize || 12);
    var lh = lineHeight || 1.3;
    var w = Math.max(20, width || 200), h = Math.max(size, height || size * lh);
    while (size > 6) {
      // 逐顯式行估算＋換行損耗，避免清單/段落譯文擠出原框蓋到下文
      var lines = String(translated || '').split('\n').reduce(function (n, para) {
        // 英文詞不斷字估行數（與畫面/匯出換行一致）
        var tokens = para.match(/[\p{L}\p{N}][\p{L}\p{N}._%+\/-]*|\s+|./gu) || [];
        var count = 1, cur = 0;
        tokens.forEach(function (tok) {
          var tw = estimateWidth(tok, size) * 1.05;
          if (cur > 0 && cur + tw > w) { count++; cur = /^\s+$/.test(tok) ? 0 : tw; }
          else cur += tw;
        });
        return n + count;
      }, 0);
      if (size + (lines - 1) * size * lh <= h + size * 0.2) break; // 首行佔字級、其後每行佔行距
      size = Math.round((size - 0.5) * 10) / 10;
    }
    return size;
  }
  /* 翻譯取代排版（wang 回報清單擠成段落、換行亂）：
     清單型區塊逐項拆段，每項保留原 x/y/欄寬/可用高/字級/行距，
     譯文逐項塞回原位置；一般段落（多行滿欄）不拆，維持整段翻譯品質。
     回傳 parts 陣列或 null（不拆）。 */
  var LIST_MARKER = /^([\u2022\u00b7\u25aa\u25e6\-\u2013\u2014*]|\d{1,3}[.)\u3001]|[A-Za-z][.)]|\(\d{1,3}\)|\u7b2c[^\s]{1,4}[\u7ae0\u7bc0\u689d\u9805])\s*/;
  function splitTranslateBlock(block) {
    var lines = ((block && block.lines) || []).filter(function (l) {
      return l && String(l.text || '').trim();
    }).slice().sort(function (a, b) { return b.y - a.y || a.x - b.x; });
    if (lines.length < 2) return null;
    var bw = Math.max(1, block.w || Math.max.apply(null, lines.map(function (l) {
      return l.x + l.w; })) - block.x);
    var markers = lines.filter(function (l) { return LIST_MARKER.test(l.text.trim()); }).length;
    var short = lines.filter(function (l) { return l.w < bw * 0.8; }).length;
    var full = lines.filter(function (l) { return l.w > bw * 0.85; }).length;
    var isList = markers >= 2 ||
      (lines.length >= 3 && short >= Math.ceil(lines.length * 2 / 3) && full <= 1);
    if (!isList) return null;
    var items = [];
    lines.forEach(function (l) {
      var isMarker = LIST_MARKER.test(l.text.trim());
      var cur = items[items.length - 1];
      // 續行：無符號且縮排比項目起點深（hanging indent）→併入上一項
      var continuation = cur && !isMarker && markers >= 2 &&
        l.x > cur.lines[0].x + (l.size || 12) * 0.6;
      if (continuation) cur.lines.push(l);
      else items.push({ lines: [l] });
    });
    if (items.length < 2) return null;
    var right = block.x + bw;
    return items.map(function (it, idx) {
      var ls = it.lines;
      var size = Math.round(ls.map(function (l) { return l.size || 12; })
        .sort(function (a, b) { return a - b; })[Math.floor(ls.length / 2)] * 10) / 10;
      var top = ls[0].y + (ls[0].size || size);
      var bottom = ls[ls.length - 1].y - size * 0.25;
      var next = items[idx + 1];
      // 可用高含與下一項的間隔（不侵入下一項字形），譯文換行有地方放
      var availBottom = next ? next.lines[0].y + (next.lines[0].size || size) + size * 0.15
        : Math.min(bottom, block.y != null ? block.y : bottom);
      var lh = ls.length > 1
        ? Math.round(((ls[0].y - ls[ls.length - 1].y) / (ls.length - 1)) / size * 100) / 100
        : (block.lineHeight || 1.3);
      if (!(lh >= 1 && lh <= 2.2)) lh = block.lineHeight || 1.3;
      return {
        x: ls[0].x, y: Math.min(bottom, availBottom),
        w: Math.max(40, right - ls[0].x),
        h: Math.max(size * 1.25, top - Math.min(bottom, availBottom)),
        fontSize: size, lineHeight: lh,
        bold: ls.every(function (l) { return l.bold; }),
        italic: ls.every(function (l) { return l.italic; }),
        lines: ls.map(function (l) { return { x: l.x, y: l.y, w: l.w, size: l.size || size }; }),
        text: ls.map(function (l) { return String(l.text).trim(); }).join(' ')
      };
    });
  }
  var api = { ACTIONS: ACTIONS, MAX_ACTIONS: MAX_ACTIONS,
    validatePlan: validatePlan, parsePlan: parsePlan, localPlan: localPlan,
    describeAction: describeAction, buildMessages: buildMessages,
    repairMessages: repairMessages, schemaText: schemaText,
    isTranslatable: isTranslatable, chunkSegments: chunkSegments,
    normalizeTranslateTarget: normalizeTranslateTarget,
    emptyTranslateMessage: emptyTranslateMessage,
    buildTranslateMessages: buildTranslateMessages,
    parseTranslations: parseTranslations, fitFontSize: fitFontSize,
    cleanTranslateText: cleanTranslateText,
    validateTranslation: validateTranslation,
    splitTranslateBlock: splitTranslateBlock,
    estimateWidth: estimateWidth };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.AgentCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
