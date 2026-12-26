/* 繁中 PDF 編輯器 v8 核心邏輯（原創實作）：
   偏好設定分類/預設、動作編輯器步驟、巨集變數展開、多文件搜尋比對、
   內容物件樹解析、原有向量形狀內容串流改寫（刪除/改色/線寬/移動/改點）。
   純邏輯不碰 DOM，renderer 與 node 測試共用。 */
(function (global) {
  'use strict';

  /* ================= 偏好設定 =================
     分類照手冊附錄偏好設定章節的分類方式（自己的措辭）；
     每類只放真的會生效的設定，沒有對應功能的類別標 note 誠實說明。 */
  function S(key, label, type, def, options, meta) {
    var o = { key: key, label: label, type: type, def: def, options: options || null };
    if (meta) { o.group = meta.group || null; o.engine = meta.engine || null; }
    return o;
  }
  var PREF_CATEGORIES = [
    { id: 'general', name: '一般', settings: [
      S('author', '您的姓名（圖章 {姓名}、註解作者）', 'text', ''),
      S('confirmDelete', '刪除註解/頁面前先確認', 'checkbox', false),
      S('recentCount', '最近檔案顯示數量', 'number', 12),
      S('restoreSession', '啟動時還原上次工作階段提示', 'checkbox', true)
    ] },
    { id: 'documents', name: '文件', settings: [
      S('openInNewTab', '開啟檔案時用新分頁', 'checkbox', true),
      S('autosaveRecovery', '自動保存復原狀態（秒，0=關閉）', 'number', 20),
      S('backupOnOverwrite', '原地覆寫儲存前自動備份 .bak', 'checkbox', true),
      S('confirmOnOverwrite', 'Ctrl+S 原地儲存前先確認（預設關閉，直接儲存）', 'checkbox', false)
    ] },
    { id: 'pageDisplay', name: '頁面顯示', settings: [
      S('defaultZoom', '開啟文件預設縮放（%，0=符合寬度）', 'number', 0),
      S('defaultView', '預設檢視模式', 'select', 'single', [['single', '單頁'], ['two', '雙頁'], ['scroll', '連續捲動']]),
      S('smoothZoom', 'Ctrl+滾輪平滑縮放', 'checkbox', true)
    ] },
    { id: 'viewing', name: '檢視', settings: [
      S('showRulers', '顯示尺規', 'checkbox', false),
      S('showGrid', '顯示格線', 'checkbox', false),
      S('snapGuides', '物件吸附參考線', 'checkbox', true),
      S('units', '量測單位', 'select', 'pt', [['pt', 'pt'], ['mm', 'mm'], ['cm', 'cm'], ['in', '英吋']])
    ] },
    { id: 'editing', name: '編輯', settings: [
      S('defaultFontSize', '新增文字預設字級', 'number', 14),
      S('defaultColor', '工具預設顏色', 'color', '#d32f2f'),
      S('defaultLineWidth', '形狀/線條預設線寬', 'number', 2),
      S('defaultOpacity', '註解預設不透明度（%）', 'number', 100)
    ] },
    { id: 'commenting', name: '註解', settings: [
      S('annotAuthor', '註解作者（空白=用姓名）', 'text', ''),
      S('highlightColor', '螢光筆預設顏色', 'color', '#ffee58'),
      S('notePopup', '新增便利貼後自動開啟內容', 'checkbox', true)
    ] },
    { id: 'forms', name: '表單', settings: [
      S('fieldFontSize', '新欄位預設字級', 'number', 12),
      S('flattenOnSave', '另存時壓平表單（預設勾選）', 'checkbox', false),
      S('highlightFields', '醒目標示表單欄位', 'checkbox', true)
    ] },
    { id: 'search', name: '搜尋', settings: [
      S('searchCase', '搜尋預設區分大小寫', 'checkbox', false),
      S('searchWord', '搜尋預設全字比對', 'checkbox', false),
      S('searchRegex', '搜尋預設使用正則', 'checkbox', false)
    ] },
    { id: 'ocr', name: 'OCR', settings: [
      S('ocrLang', 'OCR 語言', 'select', 'chi_tra+eng', [['chi_tra+eng', '繁中+英文'], ['chi_tra', '繁中'], ['eng', '英文']]),
      S('ocrDpi', 'OCR 渲染 DPI', 'number', 300),
      S('ocrPreprocess', 'OCR 前處理（對比/二值化）', 'checkbox', true)
    ] },
    { id: 'export', name: '匯出/轉換', settings: [
      S('exportDpi', '匯出圖片預設 DPI', 'number', 200),
      S('exportFormat', '匯出圖片預設格式', 'select', 'png', [['png', 'PNG'], ['jpg', 'JPG']]),
      S('optimizeOnSave', '另存時使用物件串流最佳化', 'checkbox', false)
    ] },
    { id: 'print', name: '列印', settings: [
      S('printCopies', '列印預設份數', 'number', 1),
      S('printGrayscale', '列印預設灰階', 'checkbox', false),
      S('printFit', '列印預設縮放', 'select', 'fit', [['fit', '符合紙張'], ['actual', '實際大小']])
    ] },
    { id: 'security', name: '安全', settings: [
      S('encryptMethod', '加密演算法', 'select', 'AES-256', [['AES-256', 'AES-256（建議）'], ['AES-128', 'AES-128（相容舊閱讀器）']]),
      S('warnCoverText', '存檔時警告遮蓋文字殘留', 'checkbox', true)
    ] },
    { id: 'signatures', name: '簽章', settings: [
      S('signerName', '簽署人姓名（空白=用姓名）', 'text', ''),
      S('tsaUrl', '時間戳記 TSA 網址', 'text', '')
    ] },
    { id: 'identity', name: '身分', settings: [
      S('email', '電子郵件（表單送出預設）', 'text', ''),
      S('organization', '組織/單位', 'text', '')
    ] },
    { id: 'language', name: '語言', settings: [
      S('uiLanguage', '介面語言', 'select', 'system', [['system', '跟隨系統'], ['zh-Hant', '繁體中文（台灣）'], ['en', 'English'], ['ru', 'Русский']]),
      S('docLanguage', '文件語言標記（另存時寫入 Lang）', 'text', 'zh-Hant')
    ], note: '介面語言：切換後立即套用到整個介面（含偏好設定與對話框），文件內容不翻譯。' },
    { id: 'appearance', name: '外觀', settings: [
      S('dark', '深色模式', 'checkbox', false),
      S('accentColor', '強調色', 'color', '#1565c0')
    ] },
    { id: 'toolbar', name: '工具列/版面', settings: [
      S('layout', '版面配置預設', 'select', 'standard', [['standard', '標準版面'], ['reading', '閱讀模式'], ['editing', '編輯模式'], ['forms', '表單模式'], ['minimal', '精簡模式']]),
      S('ribbonCollapsed', '啟動時收合功能區', 'checkbox', false),
      S('ribbonIconSize', '功能區圖示大小', 'select', 'medium', [['small', '小'], ['medium', '中'], ['large', '大'], ['xlarge', '特大'], ['custom', '自訂（依下方百分比）']]),
      S('ribbonIconScale', '功能區圖示大小百分比（80–160）', 'number', 100),
      S('ribbonTextScale', '功能區文字大小百分比（80–140）', 'number', 100),
      S('ribbonLabelMode', '功能區文字顯示', 'select', 'iconText', [['iconText', '圖示+文字'], ['iconOnly', '僅圖示'], ['textOnly', '僅文字']])
    ], note: '逐顆調整：在功能區按鈕上按右鍵，可個別設定該顆圖示與文字大小；未調整的按鈕跟隨上方全域設定。' },
    { id: 'shortcuts', name: '快捷鍵', settings: [
      S('altAccessKeys', 'Alt+字母切換分頁', 'checkbox', true)
    ], note: '自訂快捷鍵重新指派尚未實作（固定快捷鍵表見說明分頁）。' },
    { id: 'performance', name: '效能', settings: [
      S('thumbBatch', '縮圖批次渲染數量', 'number', 24),
      S('renderScaleCap', '頁面渲染倍率上限', 'number', 3)
    ] },
    { id: 'cache', name: '快取/記憶體', settings: [
      S('textCachePages', '文字快取頁數上限', 'number', 64)
    ] },
    { id: 'accessibility', name: '無障礙', settings: [
      S('a11yLang', '無障礙修正文件語言', 'text', 'zh-Hant'),
      S('a11yTitleFromFile', '以檔名作文件標題顯示', 'checkbox', true)
    ] },
    { id: 'readAloud', name: '朗讀', settings: [
      S('readRate', '朗讀速度（0.5–2）', 'number', 1),
      S('readPitch', '朗讀音調（0.5–2）', 'number', 1)
    ] },
    { id: 'color', name: '色彩管理', settings: [],
      note: '本程式無 ICC 色彩轉換管線，色彩意圖設定改了不會有效果，故移除假選項；灰階轉換與預檢可用。' },
    { id: 'fonts', name: '字型', settings: [
      S('embedFonts', '另存時嵌入字型子集（關閉=完整嵌入，檔案較大）', 'checkbox', true)
    ] },
    { id: 'measurement', name: '測量', settings: [
      S('measureUnit', '測量顯示單位', 'select', 'pt', [['pt', 'pt'], ['mm', 'mm'], ['cm', 'cm'], ['in', '英吋']]),
      S('measureDecimals', '測量小數位數', 'number', 1)
    ] },
    { id: 'stamps', name: '圖章', settings: [
      S('stampDefault', '預設圖章', 'text', ''),
      S('stampDateFormat', '圖章日期格式', 'text', 'YYYY-MM-DD')
    ] },
    { id: 'bookmarks', name: '書籤', settings: [
      S('bookmarkZoom', '新增書籤目的地縮放', 'select', 'fit', [['fit', '符合頁面'], ['keep', '保持目前'], ['100', '100%']])
    ] },
    { id: 'pages', name: '頁面', settings: [
      S('newPageSize', '新增空白頁尺寸', 'select', 'a4', [['a4', 'A4（210×297mm）'], ['a3', 'A3（297×420mm）'], ['a5', 'A5（148×210mm）'], ['letter', 'Letter（216×279mm）'], ['legal', 'Legal（216×356mm）'], ['same', '與目前頁相同']])
    ] },
    { id: 'attachments', name: '附件', settings: [
      S('attachWarnSize', '附件大小警告（MB）', 'number', 20)
    ] },
    { id: 'layers', name: '圖層', settings: [
      S('layerDefaultVisible', '圖層預設顯示', 'checkbox', true)
    ], note: '圖層建立/合併/屬性編輯尚未實作（可開關既有圖層）。' },
    { id: 'javascript', name: 'JavaScript', settings: [
      S('jsEnabled', '啟用文件 JavaScript（受限子集）', 'checkbox', true),
      S('jsConsoleLimit', '主控台輸出上限（行）', 'number', 200)
    ] },
    { id: 'updates', name: '更新', settings: [
      S('updateUrl', '檢查更新 JSON 網址（手動）', 'text', ''),
      S('updateAutoCheck', '啟動時自動檢查更新', 'checkbox', false)
    ], note: '自動檢查預設關閉；開啟後啟動時會連到你填的網址。' },
    { id: 'backup', name: '備份/復原', settings: [
      S('recoveryEnabled', '異常關閉復原', 'checkbox', true),
      S('backupSuffix', '備份副檔名', 'text', '.bak')
    ] },
    { id: 'fileAssoc', name: '檔案關聯', settings: [],
      note: '免安裝版以 scripts/install-sendto.ps1 註冊傳送到與 .pdf 關聯（可移除）；此處無即時設定。' },
    { id: 'cloud', name: '雲端儲存', settings: [],
      note: '離線定位：不連 Drive/OneDrive/SharePoint 等外部帳號（已同意不做）。' },
    { id: 'ai', name: 'AI / LLM', settings: [
      S('llmEngine', 'LLM 引擎', 'select', 'ollama', [['llama', '內建 llama.cpp（離線、內容不出本機）'], ['ollama', '本機 Ollama（離線、內容不出本機）'], ['api', 'OpenAI 相容 API（內容送往該服務）']], { group: '引擎' }),
      S('llmLlamaModel', '目前模型（啟動後自動填）', 'text', '', null, { group: '引擎', engine: 'llama' }),
      S('llmLlamaUrl', 'llama.cpp 端點網址（啟動後自動填）', 'text', 'http://localhost:8080/v1', null, { group: '引擎', engine: 'llama' }),
      S('llmOllamaModel', 'Ollama 模型名（先 ollama pull 下載）', 'text', '', null, { group: '引擎', engine: 'ollama' }),
      S('llmOllamaUrl', 'Ollama 端點網址', 'text', 'http://localhost:11434', null, { group: '引擎', engine: 'ollama' }),
      S('llmApiBaseUrl', 'API base URL', 'text', 'https://api.openai.com/v1', null, { group: '引擎', engine: 'api' }),
      S('llmApiModel', 'API 模型名', 'text', '', null, { group: '引擎', engine: 'api' }),
      S('llmApiKey', 'API 金鑰（只存本機設定檔）', 'password', '', null, { group: '引擎', engine: 'api' }),
      S('llmTargetLang', '總結/翻譯目標語言', 'select', 'zh-TW', [['zh-TW', '繁體中文（台灣用語）'], ['zh-CN', '簡體中文'], ['en', '英文'], ['ja', '日文'], ['ko', '韓文'], ['vi', '越南文'], ['th', '泰文'], ['id', '印尼文'], ['fr', '法文'], ['de', '德文'], ['es', '西班牙文'], ['ru', '俄文']], { group: '回答設定' }),
      S('llmChunkChars', '長文件每段字數上限', 'number', 6000, null, { group: '回答設定' }),
      S('llmStream', '串流輸出（邊產生邊顯示）', 'checkbox', true, null, { group: '回答設定' }),
      S('searchApiUrl', '搜尋 API URL（空白=免金鑰公開搜尋，可含 {q}）', 'text', '', null, { group: '上網搜尋（AI 查證用）' }),
      S('searchApiKey', '搜尋 API 金鑰（只存本機）', 'password', '', null, { group: '上網搜尋（AI 查證用）' })
    ], note: '隱私：選 API 引擎時，文件內容會送到你填的服務；選內建 llama.cpp 或本機 Ollama 則內容不出本機。API 金鑰只存本機設定檔，匯出設定 JSON 時會自動排除金鑰。' },
    { id: 'advanced', name: '進階', settings: [
      S('enginePreferRust', '優先使用 Rust 核心（失敗自動 fallback JS）', 'checkbox', true),
      S('contentStreamLimitMB', '內容串流解析上限（MB）', 'number', 4)
    ] }
  ];

  function prefDefaults() {
    var out = {};
    PREF_CATEGORIES.forEach(function (c) {
      c.settings.forEach(function (s) { out[s.key] = s.def; });
    });
    return out;
  }
  /* #148 逐顆按鈕大小驗證（與 v12-ui.js 同規則）：壞鍵/非數字丟棄、
     超範圍夾回上下限（圖示 12–56px、文字 10–18px）、最多 600 顆，
     避免匯入的惡意設定塞爆版面。 */
  function sanitizeRibbonButtonSizes(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    var re = /^[A-Za-z0-9_-]+:(tool|act|pane|id|btn):[^:#\s]{1,80}#\d{1,3}$/;
    Object.keys(obj).slice(0, 600).forEach(function (k) {
      if (!re.test(k)) return;
      var v = obj[k];
      if (!v || typeof v !== 'object') return;
      var icon = parseFloat(v.icon), label = parseFloat(v.label);
      if (!isFinite(icon) || !isFinite(label)) return;
      out[k] = {
        icon: Math.round(Math.min(56, Math.max(12, icon)) * 2) / 2,
        label: Math.round(Math.min(18, Math.max(10, label)) * 2) / 2
      };
    });
    return out;
  }
  function mergePrefs(saved) {
    var out = prefDefaults();
    if (saved && typeof saved === 'object') {
      Object.keys(out).forEach(function (k) {
        if (saved[k] !== undefined && saved[k] !== null) out[k] = saved[k];
      });
      // 保留舊版欄位（author/dark 已在定義內；其餘未知欄位原樣保留不丟）
      Object.keys(saved).forEach(function (k) { if (!(k in out)) out[k] = saved[k]; });
      // 舊版 layout 選項 compact/wide 對應不到實際版面預設，遷移到最接近的預設
      if (out.layout === 'compact') out.layout = 'minimal';
      else if (out.layout === 'wide') out.layout = 'standard';
      else if (['standard', 'reading', 'editing', 'forms', 'minimal'].indexOf(out.layout) < 0)
        out.layout = 'standard';
      if (out.ribbonButtonSizes !== undefined)
        out.ribbonButtonSizes = sanitizeRibbonButtonSizes(out.ribbonButtonSizes);
    }
    return out;
  }
  /* 匯入設定安全清理：剔除金鑰與本機路徑/端點欄位，避免惡意設定植入
     執行檔路徑或把金鑰送往攻擊者端點；既有本機值保留不被匯入覆蓋。 */
  var SENSITIVE_PREF_KEYS = ['llmApiKey', 'hfToken', 'llamaServerPath', 'modelDir',
    'llmApiBaseUrl', 'llmOllamaUrl', 'updateUrl', 'tsaUrl'];
  function sanitizeImportedPrefs(imported, current) {
    var clean = Object.assign({}, imported || {});
    SENSITIVE_PREF_KEYS.forEach(function (k) { delete clean[k]; });
    var out = mergePrefs(clean);
    SENSITIVE_PREF_KEYS.forEach(function (k) {
      if (current && current[k] !== undefined) out[k] = current[k];
    });
    return out;
  }
  /* #3 密碼安全政策範本 */
  var PASSWORD_POLICIES = [
    { id:'none', name:'不套用政策', minLength:1, requireUpper:false, requireLower:false, requireDigit:false, requireSymbol:false },
    { id:'basic', name:'基本（8 碼，含英文字母與數字）', minLength:8, requireUpper:false, requireLower:false, requireDigit:true, requireSymbol:false, requireLetter:true },
    { id:'strong', name:'強（12 碼，大小寫＋數字＋符號）', minLength:12, requireUpper:true, requireLower:true, requireDigit:true, requireSymbol:true },
    { id:'gov', name:'機關（14 碼，大小寫＋數字＋符號）', minLength:14, requireUpper:true, requireLower:true, requireDigit:true, requireSymbol:true }
  ];
  function validatePasswordPolicy(password, policyId) {
    var pol = PASSWORD_POLICIES.filter(function(p){return p.id===policyId;})[0] || PASSWORD_POLICIES[0];
    var pw = String(password || ''), errors = [];
    if (pw.length < pol.minLength) errors.push('至少 ' + pol.minLength + ' 碼');
    if (pol.requireLetter && !/[A-Za-z]/.test(pw)) errors.push('需含英文字母');
    if (pol.requireUpper && !/[A-Z]/.test(pw)) errors.push('需含大寫字母');
    if (pol.requireLower && !/[a-z]/.test(pw)) errors.push('需含小寫字母');
    if (pol.requireDigit && !/[0-9]/.test(pw)) errors.push('需含數字');
    if (pol.requireSymbol && !/[^A-Za-z0-9]/.test(pw)) errors.push('需含符號');
    return { ok: errors.length === 0, policy: pol, errors: errors };
  }
  function prefCategoriesWithSettings() {
    return PREF_CATEGORIES.filter(function (c) { return c.settings.length; }).length;
  }

  /* ================= 巨集變數 =================
     浮水印/頁首頁尾/檔名樣板可用；未知變數原樣保留。 */
  function macroVariables(ctx) {
    ctx = ctx || {};
    var now = ctx.now || new Date();
    var pad = function (n, w) { return String(n).padStart(w || 2, '0'); };
    var file = String(ctx.fileName || '文件.pdf');
    var base = file.replace(/\.pdf$/i, '');
    return {
      '{file}': file, '{filename}': file, '{basename}': base,
      '{page}': String(ctx.page || 1), '{total}': String(ctx.total || 1),
      '{n}': String(ctx.page || 1),
      '{date}': now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()),
      '{time}': pad(now.getHours()) + ':' + pad(now.getMinutes()),
      '{datetime}': now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) +
        ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()),
      '{year}': String(now.getFullYear()), '{month}': pad(now.getMonth() + 1),
      '{day}': pad(now.getDate()), '{hour}': pad(now.getHours()),
      '{minute}': pad(now.getMinutes()), '{second}': pad(now.getSeconds()),
      '{author}': String(ctx.author || ''), '{姓名}': String(ctx.author || ''),
      '{title}': String(ctx.title || base), '{bookmark}': String(ctx.bookmark || ''),
      '{pageLabel}': String(ctx.pageLabel || ctx.page || 1),
      '{user}': String(ctx.user || ''), '{computer}': String(ctx.computer || ''),
      '{folder}': String(ctx.folder || ''),
      '{日期}': now.getFullYear() + '/' + pad(now.getMonth() + 1) + '/' + pad(now.getDate()),
      '{時間}': pad(now.getHours()) + ':' + pad(now.getMinutes()),
      '{頁碼}': String(ctx.page || 1), '{總頁數}': String(ctx.total || 1),
      '{檔名}': file, '{標題}': String(ctx.title || base)
    };
  }
  function expandMacroVars(tpl, ctx) {
    var vars = macroVariables(ctx);
    return String(tpl || '').replace(/\{[^{}]+\}/g, function (m) {
      return m in vars ? vars[m] : m;
    });
  }

  /* ================= 動作編輯器 =================
     步驟類型對應既有命令；batch=true 者可套用到多檔（走 batchTransform
     或 renderer 的逐檔處理），其餘為文件內動作（跳頁/提示/JS 等）。 */
  var ACTION_TYPES = [
    { type: 'watermark', label: '加入浮水印', batch: true, fields: [
      { key: 'text', label: '浮水印文字（可用 {date} {file} 等變數）', def: '機密' },
      { key: 'opacity', label: '不透明度 0–1', def: '0.18' },
      { key: 'rotation', label: '旋轉角度', def: '45' } ] },
    { type: 'pagenumbers', label: '加入頁碼（頁尾置中）', batch: true, fields: [
      { key: 'template', label: '頁碼樣板', def: '第 {page} 頁 / 共 {total} 頁' } ] },
    { type: 'headerfooter', label: '頁首/頁尾', batch: true, fields: [
      { key: 'header', label: '頁首（置中，可用變數）', def: '{title}' },
      { key: 'footer', label: '頁尾（置中，可用變數）', def: '{date}' } ] },
    { type: 'rotate', label: '旋轉頁面', batch: true, fields: [
      { key: 'angle', label: '角度（90/180/270）', def: '90' } ] },
    { type: 'optimize', label: '最佳化（物件串流壓縮）', batch: true, fields: [] },
    { type: 'metadata', label: '設定文件資訊', batch: true, fields: [
      { key: 'title', label: '標題（可用變數）', def: '{basename}' },
      { key: 'author', label: '作者', def: '' } ] },
    { type: 'gotoPage', label: '跳到頁面', batch: false, fields: [
      { key: 'page', label: '頁碼', def: '1' } ] },
    { type: 'alert', label: '顯示訊息', batch: false, fields: [
      { key: 'message', label: '訊息（可用變數）', def: '完成' } ] },
    { type: 'javascript', label: '執行 JavaScript（受限子集）', batch: false, fields: [
      { key: 'code', label: '程式碼（doc/app/console）', def: 'console.log(doc.numPages)' } ] },
    { type: 'resetForm', label: '重設表單', batch: false, fields: [] },
    { type: 'setLayer', label: '圖層顯示/隱藏', batch: false, fields: [
      { key: 'name', label: '圖層名稱', def: '' },
      { key: 'visible', label: '顯示（1/0）', def: '1' } ] },
    { type: 'openLink', label: '開啟連結', batch: false, fields: [
      { key: 'url', label: '網址', def: 'https://' } ] }
  ];
  function actionType(type) {
    return ACTION_TYPES.filter(function (a) { return a.type === type; })[0] || null;
  }
  function validateAction(action) {
    if (!action || typeof action !== 'object') return '動作格式錯誤';
    if (!String(action.name || '').trim()) return '請輸入動作名稱';
    if (!Array.isArray(action.steps) || !action.steps.length) return '請至少加入一個步驟';
    for (var i = 0; i < action.steps.length; i++) {
      if (!actionType(action.steps[i].type)) return '未知步驟類型：' + action.steps[i].type;
    }
    return '';
  }
  function serializeAction(action) {
    return JSON.stringify({ app: 'pdf-editor-tw', kind: 'action', version: 1,
      name: action.name, steps: action.steps }, null, 2);
  }
  function parseAction(text) {
    var obj = JSON.parse(text);
    var action = { name: obj.name, steps: obj.steps };
    var err = validateAction(action);
    if (err) throw new Error(err);
    return action;
  }
  /* 依序執行步驟；handlers[type](step, ctx) 可回傳 Promise。
     回傳每步結果；一步失敗即停並標記（不假裝全部成功）。 */
  async function runActionSteps(action, handlers, ctx) {
    var err = validateAction(action);
    if (err) throw new Error(err);
    var results = [];
    for (var i = 0; i < action.steps.length; i++) {
      var step = action.steps[i];
      var fn = handlers[step.type];
      if (!fn) { results.push({ step: step.type, ok: false, error: '此環境不支援此步驟' }); break; }
      try {
        var r = await fn(step, ctx || {});
        results.push({ step: step.type, ok: true, result: r });
      } catch (e) {
        results.push({ step: step.type, ok: false, error: e.message });
        break;
      }
    }
    return results;
  }

  /* ================= 多文件搜尋 ================= */
  function searchInPages(pagesText, query, opts) {
    opts = opts || {};
    var hits = [];
    if (!query) return hits;
    var re = null;
    if (opts.regex) {
      try { re = new RegExp(query, opts.caseSensitive ? 'g' : 'gi'); }
      catch (e) { return [{ error: '正則表達式錯誤：' + e.message }]; }
    }
    (pagesText || []).forEach(function (text, pi) {
      var t = String(text || '');
      if (re) {
        var m; re.lastIndex = 0;
        while ((m = re.exec(t)) && hits.length < (opts.limit || 500)) {
          hits.push({ page: pi, index: m.index, match: m[0],
            context: t.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30) });
          if (m.index === re.lastIndex) re.lastIndex++;
        }
      } else {
        var hay = opts.caseSensitive ? t : t.toLowerCase();
        var needle = opts.caseSensitive ? query : query.toLowerCase();
        var pos = 0;
        while (hits.length < (opts.limit || 500)) {
          var idx = hay.indexOf(needle, pos);
          if (idx < 0) break;
          if (opts.wholeWord) {
            var before = idx > 0 ? hay[idx - 1] : ' ';
            var after = idx + needle.length < hay.length ? hay[idx + needle.length] : ' ';
            if (/[A-Za-z0-9_]/.test(before) || /[A-Za-z0-9_]/.test(after)) { pos = idx + 1; continue; }
          }
          hits.push({ page: pi, index: idx, match: t.slice(idx, idx + needle.length),
            context: t.slice(Math.max(0, idx - 30), idx + needle.length + 30) });
          pos = idx + Math.max(1, needle.length);
        }
      }
    });
    return hits;
  }

  /* ================= 內容串流：向量路徑解析與改寫 =================
     解析 m/l/c/v/y/h/re 路徑 + 繪製運算子（S、s、f、B、b 等），
     追蹤 CTM（q/Q/cm）與描邊/填色/線寬；記錄每條路徑在串流中的
     字元範圍（路徑建構起點到繪製運算子結束），供底層改寫。
     限制（誠實標記）：路徑若與裁切（W n）、透明群組、虛線、混色交錯，
     改寫時以 q…Q 包覆重生路徑，裁切/虛線/混色不保留；Form XObject
     內部路徑不在頁面內容串流，無法在此編輯。 */
  function tokenizeContent(s) {
    var toks = [], i = 0, n = s.length;
    while (i < n) {
      var c = s[i];
      if (c === '%') { while (i < n && s[i] !== '\n') i++; continue; }
      if (/\s/.test(c)) { i++; continue; }
      var start = i;
      if (c === '(') {
        i++; var depth = 1;
        while (i < n && depth > 0) {
          if (s[i] === '\\') { i += 2; continue; }
          if (s[i] === '(') depth++;
          else if (s[i] === ')') depth--;
          i++;
        }
        toks.push({ type: 'string', value: s.slice(start, i), start: start, end: i });
      } else if (c === '<' && s[i + 1] === '<') {
        toks.push({ type: 'dictStart', value: '<<', start: start, end: i + 2 }); i += 2;
      } else if (c === '>' && s[i + 1] === '>') {
        toks.push({ type: 'dictEnd', value: '>>', start: start, end: i + 2 }); i += 2;
      } else if (c === '<') {
        while (i < n && s[i] !== '>') i++;
        i++;
        toks.push({ type: 'hex', value: s.slice(start, i), start: start, end: i });
      } else if (c === '[' || c === ']') {
        toks.push({ type: c === '[' ? 'arrStart' : 'arrEnd', value: c, start: start, end: i + 1 }); i++;
      } else if (c === '/') {
        i++;
        while (i < n && !/[\s\[\]<>(){}\/%]/.test(s[i])) i++;
        toks.push({ type: 'name', value: s.slice(start + 1, i), start: start, end: i });
      } else {
        while (i < n && !/[\s\[\]<>(){}\/%]/.test(s[i])) i++;
        var word = s.slice(start, i);
        var num = Number(word);
        if (word !== '' && Number.isFinite(num) && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
          toks.push({ type: 'number', value: num, start: start, end: i });
        } else {
          toks.push({ type: 'op', value: word, start: start, end: i });
          if (word === 'ID') {
            var ei = s.indexOf(' EI', i);
            if (ei < 0) ei = n - 3;
            toks.push({ type: 'raw', value: '', start: i, end: ei + 1 });
            i = ei + 1;
          }
        }
      }
    }
    return toks;
  }
  function mulMat(m, n2) {
    return [m[0] * n2[0] + m[2] * n2[1], m[1] * n2[0] + m[3] * n2[1],
      m[0] * n2[2] + m[2] * n2[3], m[1] * n2[2] + m[3] * n2[3],
      m[0] * n2[4] + m[2] * n2[5] + m[4], m[1] * n2[4] + m[3] * n2[5] + m[5]];
  }
  var IDENT = [1, 0, 0, 1, 0, 0];
  function parseVectorPaths(content) {
    var s = String(content || '');
    var toks = tokenizeContent(s);
    var shapes = [], operands = [];
    var ctm = IDENT.slice(), stack = [];
    var stroke = [0, 0, 0], fill = [0, 0, 0], lineWidth = 1;
    var path = null; // {segments:[], start:Number, hasClip}
    var xf = function (x, y) {
      return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
    };
    var numsOf = function () {
      return operands.filter(function (o) { return o.type === 'number'; })
        .map(function (o) { return o.value; });
    };
    var opStart = function (t) { return operands.length ? operands[0].start : t.start; };
    toks.forEach(function (t) {
      if (t.type !== 'op') { operands.push(t); return; }
      var nums = numsOf();
      var last = function (k) { return nums.slice(nums.length - k); };
      switch (t.value) {
        case 'q': stack.push([ctm.slice(), stroke.slice(), fill.slice(), lineWidth]); break;
        case 'Q': { var st = stack.pop(); if (st) { ctm = st[0]; stroke = st[1]; fill = st[2]; lineWidth = st[3]; } break; }
        case 'cm': if (nums.length >= 6) ctm = mulMat(ctm, last(6)); break;
        case 'w': if (nums.length) lineWidth = nums[nums.length - 1]; break;
        case 'RG': if (nums.length >= 3) stroke = last(3); break;
        case 'rg': if (nums.length >= 3) fill = last(3); break;
        case 'G': if (nums.length) { var g = nums[nums.length - 1]; stroke = [g, g, g]; } break;
        case 'g': if (nums.length) { var g2 = nums[nums.length - 1]; fill = [g2, g2, g2]; } break;
        case 'K': if (nums.length >= 4) { var k4 = last(4); stroke = [1 - Math.min(1, k4[0] + k4[3]), 1 - Math.min(1, k4[1] + k4[3]), 1 - Math.min(1, k4[2] + k4[3])]; } break;
        case 'k': if (nums.length >= 4) { var k5 = last(4); fill = [1 - Math.min(1, k5[0] + k5[3]), 1 - Math.min(1, k5[1] + k5[3]), 1 - Math.min(1, k5[2] + k5[3])]; } break;
        case 'm': case 'l': {
          if (!path) path = { segments: [], start: opStart(t), hasClip: false };
          if (nums.length >= 2) { var p = last(2); path.segments.push({ op: t.value, pts: [xf(p[0], p[1])] }); }
          break; }
        case 'c': {
          if (!path) path = { segments: [], start: opStart(t), hasClip: false };
          if (nums.length >= 6) { var p6 = last(6);
            path.segments.push({ op: 'c', pts: [xf(p6[0], p6[1]), xf(p6[2], p6[3]), xf(p6[4], p6[5])] }); }
          break; }
        case 'v': case 'y': {
          if (!path) path = { segments: [], start: opStart(t), hasClip: false };
          if (nums.length >= 4) { var p4 = last(4);
            path.segments.push({ op: t.value, pts: [xf(p4[0], p4[1]), xf(p4[2], p4[3])] }); }
          break; }
        case 'h': if (path) path.segments.push({ op: 'h', pts: [] }); break;
        case 're': {
          if (!path) path = { segments: [], start: opStart(t), hasClip: false };
          if (nums.length >= 4) { var r = last(4);
            path.segments.push({ op: 're', pts: [xf(r[0], r[1]), xf(r[0] + r[2], r[1]),
              xf(r[0] + r[2], r[1] + r[3]), xf(r[0], r[1] + r[3])] }); }
          break; }
        case 'W': case 'W*': if (path) path.hasClip = true; break;
        case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*':
        case 'b': case 'b*': case 'n': {
          if (path && path.segments.length && t.value !== 'n') {
            var pts = [];
            path.segments.forEach(function (seg) { seg.pts.forEach(function (p) { pts.push(p); }); });
            var xs = pts.map(function (p) { return p[0]; }), ys = pts.map(function (p) { return p[1]; });
            var minx = Math.min.apply(null, xs), miny = Math.min.apply(null, ys);
            var closed = path.segments.some(function (seg) { return seg.op === 'h' || seg.op === 're'; }) ||
              ['s', 'b', 'b*'].indexOf(t.value) >= 0;
            var kind = classifyPath(path.segments, closed);
            shapes.push({
              index: shapes.length, kind: kind, segments: path.segments,
              points: pts, closed: closed, hasClip: !!path.hasClip,
              bbox: [minx, miny, Math.max.apply(null, xs) - minx, Math.max.apply(null, ys) - miny],
              stroke: stroke.slice(), fill: fill.slice(), lineWidth: lineWidth,
              paint: ['S', 's'].indexOf(t.value) >= 0 ? 'stroke'
                : ['f', 'F', 'f*'].indexOf(t.value) >= 0 ? 'fill' : 'fillStroke',
              paintOp: t.value, start: path.start, end: t.end
            });
          }
          path = null;
          break; }
        default: break;
      }
      operands = [];
    });
    return shapes;
  }
  function classifyPath(segments, closed) {
    var ops = segments.map(function (s) { return s.op; });
    if (ops.length === 1 && ops[0] === 're') return 'rect';
    if (ops.every(function (o) { return o === 'm' || o === 'l' || o === 'h'; })) {
      if (segments.length === 2 && !closed) return 'line';
      return closed ? 'polygon' : 'polyline';
    }
    if (ops.some(function (o) { return o === 'c' || o === 'v' || o === 'y'; })) return 'curve';
    return 'path';
  }
  function fmtNum(v) { return Math.round(v * 100) / 100; }
  function hexToRgbArr(hex) {
    var h = String(hex || '').replace('#', '');
    if (h.length !== 6) return null;
    var n = parseInt(h, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  function rgbArrToHex(c) {
    if (!c) return '#000000';
    return '#' + c.map(function (v) {
      return Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
    }).join('');
  }
  /* 依編輯重生路徑運算子（絕對座標，q…Q 包覆）。
     edit: {delete, stroke:'#rrggbb', fill:'#rrggbb', lineWidth, dx, dy,
            points:[[x,y],...]（取代 m/l/re 端點，依序）} */
  function regenerateShape(shape, edit) {
    if (edit.delete) return '';
    var dx = edit.dx || 0, dy = edit.dy || 0;
    var stroke = edit.stroke ? hexToRgbArr(edit.stroke) : shape.stroke;
    var fill = edit.fill ? hexToRgbArr(edit.fill) : shape.fill;
    var lw = edit.lineWidth != null ? edit.lineWidth : shape.lineWidth;
    var pointIdx = 0;
    var pt = function (p) {
      var q = p;
      if (edit.points && pointIdx < edit.points.length) q = edit.points[pointIdx];
      pointIdx++;
      return fmtNum(q[0] + dx) + ' ' + fmtNum(q[1] + dy);
    };
    var out = ['q'];
    if (shape.paint !== 'fill') out.push(stroke.map(fmtNum).join(' ') + ' RG');
    if (shape.paint !== 'stroke') out.push(fill.map(fmtNum).join(' ') + ' rg');
    out.push(fmtNum(lw) + ' w');
    shape.segments.forEach(function (seg) {
      if (seg.op === 'h') { out.push('h'); return; }
      if (seg.op === 're') {
        // re 以四角點重生為 m/l/l/l/h（改點後仍正確）
        out.push(pt(seg.pts[0]) + ' m');
        out.push(pt(seg.pts[1]) + ' l');
        out.push(pt(seg.pts[2]) + ' l');
        out.push(pt(seg.pts[3]) + ' l');
        out.push('h');
        return;
      }
      out.push(seg.pts.map(pt).join(' ') + ' ' + seg.op);
    });
    out.push(shape.paintOp);
    out.push('Q');
    return out.join('\n');
  }
  /* 對內容串流套用多個向量編輯（依 index）。回傳 {content, applied, shapes}。
     索引以 parseVectorPaths 的順序為準；編輯範圍不重疊時全部套用。 */
  function rewriteVectorShapes(content, edits) {
    var shapes = parseVectorPaths(content);
    var byIndex = {};
    (edits || []).forEach(function (e) { byIndex[e.index] = e; });
    var applied = 0;
    var ranges = [];
    shapes.forEach(function (sh) {
      var e = byIndex[sh.index];
      if (!e) return;
      ranges.push({ start: sh.start, end: sh.end, text: regenerateShape(sh, e) });
      applied++;
    });
    ranges.sort(function (a, b) { return b.start - a.start; });
    var out = String(content || '');
    ranges.forEach(function (r) { out = out.slice(0, r.start) + r.text + out.slice(r.end); });
    return { content: out, applied: applied, shapes: shapes };
  }

  /* ================= 內容物件樹 =================
     由內容串流彙整：文字運算子、圖片 Do、向量形狀、裁切、表單 XObject。 */
  function buildContentTree(content) {
    var s = String(content || '');
    var toks = tokenizeContent(s);
    var textOps = 0, images = [], clips = 0, xobjects = [];
    var operands = [];
    toks.forEach(function (t) {
      if (t.type !== 'op') { operands.push(t); return; }
      if (['Tj', 'TJ', "'", '"'].indexOf(t.value) >= 0) textOps++;
      if (t.value === 'Do') {
        var nameTok = operands.filter(function (o) { return o.type === 'name'; })[0];
        if (nameTok) xobjects.push(nameTok.value);
      }
      if (t.value === 'W' || t.value === 'W*') clips++;
      operands = [];
    });
    var shapes = parseVectorPaths(s);
    return {
      textOps: textOps,
      images: xobjects,
      clips: clips,
      shapes: shapes,
      tree: [
        { kind: 'text', label: '文字', count: textOps },
        { kind: 'image', label: '圖片/XObject', count: xobjects.length, names: xobjects },
        { kind: 'vector', label: '向量形狀', count: shapes.length },
        { kind: 'clip', label: '裁切路徑', count: clips }
      ]
    };
  }


  /* ================= 受限運算式/文件腳本（CSP 無 unsafe-eval） =================
     取代 new Function：只支援數字/字串/括號/四則運算與 doc.* 唯讀欄位，
     以及 console.log(...) / app.alert(...) 陳述句。 */
  function evalArithmetic(expr, vars) {
    var src = String(expr || ''), i = 0;
    vars = vars || {};
    function skip() { while (i < src.length && /\s/.test(src[i])) i++; }
    function parseExpr() {
      var v = parseTerm();
      for (;;) { skip(); if (src[i] === '+') { i++; v = add(v, parseTerm()); }
        else if (src[i] === '-') { i++; v = num(v) - num(parseTerm()); } else return v; }
    }
    function add(a, b) {
      return (typeof a === 'string' || typeof b === 'string') ? String(a) + String(b) : a + b;
    }
    function num(v) { var n = Number(v); if (!isFinite(n)) throw new Error('不是數字：' + v); return n; }
    function parseTerm() {
      var v = parseFactor();
      for (;;) { skip();
        if (src[i] === '*') { i++; v = num(v) * num(parseFactor()); }
        else if (src[i] === '/') { i++; v = num(v) / num(parseFactor()); }
        else if (src[i] === '%') { i++; v = num(v) % num(parseFactor()); }
        else return v; }
    }
    function parseFactor() {
      skip();
      if (src[i] === '-') { i++; return -num(parseFactor()); }
      if (src[i] === '+') { i++; return num(parseFactor()); }
      if (src[i] === '(') { i++; var v = parseExpr(); skip();
        if (src[i] !== ')') throw new Error('缺少右括號'); i++; return v; }
      if (src[i] === '"' || src[i] === "'") {
        var q = src[i++], out = '';
        while (i < src.length && src[i] !== q) {
          if (src[i] === '\\') { i++; out += src[i] === 'n' ? '\n' : src[i]; i++; }
          else out += src[i++];
        }
        if (src[i] !== q) throw new Error('字串未結束');
        i++; return out;
      }
      var m = /^[0-9]*\.?[0-9]+/.exec(src.slice(i));
      if (m) { i += m[0].length; return parseFloat(m[0]); }
      m = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(src.slice(i));
      if (m) {
        i += m[0].length;
        if (m[0] in vars) return vars[m[0]];
        throw new Error('不支援的變數：' + m[0] + '（僅 doc.numPages/doc.page/doc.title）');
      }
      throw new Error('無法解析運算式位置 ' + i);
    }
    var result = parseExpr();
    skip();
    if (i < src.length) throw new Error('運算式有多餘內容：' + src.slice(i));
    return result;
  }
  function evalDocScript(code, docApi) {
    var logs = [];
    var vars = { 'doc.numPages': docApi.numPages, 'doc.page': docApi.page,
      'doc.title': docApi.title || '' };
    String(code || '').split(';').forEach(function (stmt) {
      stmt = stmt.trim();
      if (!stmt) return;
      var m = /^(console\.log|app\.alert)\s*\((.*)\)$/s.exec(stmt);
      if (!m) throw new Error('僅支援 console.log(...) 與 app.alert(...)：' + stmt.slice(0, 40));
      logs.push(String(evalArithmetic(m[2], vars)));
    });
    return logs;
  }

  /* #64 偏好接線輔助（純邏輯可測） */
  function formatStampDate(fmt, d) {
    d = d || new Date();
    var p = function (n) { return String(n).padStart(2, '0'); };
    return String(fmt || 'YYYY-MM-DD')
      .replace(/YYYY/g, d.getFullYear()).replace(/MM/g, p(d.getMonth() + 1))
      .replace(/DD/g, p(d.getDate())).replace(/HH/g, p(d.getHours()))
      .replace(/mm/g, p(d.getMinutes())).replace(/ss/g, p(d.getSeconds()));
  }
  var MEASURE_PER_PT = { pt: 1, mm: 25.4 / 72, cm: 2.54 / 72, in: 1 / 72 };
  function measureConvert(ptValue, unit, decimals, area) {
    var f = MEASURE_PER_PT[unit] != null ? MEASURE_PER_PT[unit] : 1;
    var v = ptValue * (area ? f * f : f);
    var dec = Math.max(0, Math.min(4, decimals == null ? 1 : decimals));
    return v.toFixed(dec);
  }
  /* 常用紙張尺寸（pt；mm×72/25.4 四捨五入）。新建空白檔、縮圖右鍵新增空白頁、
     偏好設定共用同一份，避免各處尺寸不一致。 */
  var PAGE_SIZES = [
    { kind: 'a3', label: 'A3（297×420mm）', w: 842, h: 1191 },
    { kind: 'a4', label: 'A4（210×297mm）', w: 595, h: 842 },
    { kind: 'a5', label: 'A5（148×210mm）', w: 420, h: 595 },
    { kind: 'letter', label: 'Letter（216×279mm）', w: 612, h: 792 },
    { kind: 'legal', label: 'Legal（216×356mm）', w: 612, h: 1008 }
  ];
  function blankPageSize(kind, curW, curH) {
    if (kind === 'same' && curW && curH) return { w: curW, h: curH };
    for (var i = 0; i < PAGE_SIZES.length; i++)
      if (PAGE_SIZES[i].kind === kind) return { w: PAGE_SIZES[i].w, h: PAGE_SIZES[i].h };
    return { w: 595, h: 842 }; // 預設 A4
  }
  function bookmarkZoomValue(kind, currentScale) {
    if (kind === '100') return 1;
    if (kind === 'keep') return currentScale || null;
    return null; // fit = 不指定縮放，閱讀器符合頁面
  }
  function clampNum(v, lo, hi, def) {
    v = parseFloat(v); if (!isFinite(v)) return def;
    return Math.max(lo, Math.min(hi, v));
  }
  var api = {
    PREF_CATEGORIES: PREF_CATEGORIES,
    prefDefaults: prefDefaults, mergePrefs: mergePrefs,
    sanitizeImportedPrefs: sanitizeImportedPrefs,
    sanitizeRibbonButtonSizes: sanitizeRibbonButtonSizes, SENSITIVE_PREF_KEYS: SENSITIVE_PREF_KEYS,
    prefCategoriesWithSettings: prefCategoriesWithSettings,
    macroVariables: macroVariables, expandMacroVars: expandMacroVars,
    ACTION_TYPES: ACTION_TYPES, actionType: actionType,
    validateAction: validateAction, serializeAction: serializeAction,
    parseAction: parseAction, runActionSteps: runActionSteps,
    searchInPages: searchInPages,
    tokenizeContent: tokenizeContent, parseVectorPaths: parseVectorPaths,
    rewriteVectorShapes: rewriteVectorShapes, regenerateShape: regenerateShape,
    buildContentTree: buildContentTree,
    hexToRgbArr: hexToRgbArr, rgbArrToHex: rgbArrToHex,
    evalArithmetic: evalArithmetic, evalDocScript: evalDocScript,
    formatStampDate: formatStampDate, measureConvert: measureConvert,
    blankPageSize: blankPageSize, PAGE_SIZES: PAGE_SIZES, bookmarkZoomValue: bookmarkZoomValue, clampNum: clampNum,
    PASSWORD_POLICIES: PASSWORD_POLICIES, validatePasswordPolicy: validatePasswordPolicy
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.V8Core = api;
})(typeof window !== 'undefined' ? window : globalThis);
