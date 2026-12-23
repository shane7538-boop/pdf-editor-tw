/* 繁中 PDF 編輯器 v9 核心邏輯（原創實作）：校對工具、自由螢光、混色模式、
   寄送 Email、ICC 色彩管理、自訂快捷鍵、順序/標籤/3D/拼字窗格的純邏輯。
   renderer 與 node 測試共用，不碰 DOM（PDF 寫入用傳入的 PDFLib）。 */
(function (global) {
  'use strict';

  /* ================= 混色模式 ================= */
  var BLEND_MODES = [
    ['Normal', '正常'], ['Multiply', '色彩增值'], ['Screen', '濾色'],
    ['Overlay', '覆蓋'], ['Darken', '變暗'], ['Lighten', '變亮'],
    ['ColorDodge', '加亮顏色'], ['ColorBurn', '加深顏色'],
    ['HardLight', '強烈光源'], ['SoftLight', '柔和光源'],
    ['Difference', '差異化'], ['Exclusion', '排除'],
    ['Hue', '色相'], ['Saturation', '飽和度'], ['Color', '顏色'],
    ['Luminosity', '明度']
  ];
  function normalizeBlendMode(m) {
    var hit = BLEND_MODES.filter(function (b) { return b[0] === m; })[0];
    return hit ? hit[0] : 'Normal';
  }
  /* 把 ExtGState（/BM 混色）掛到頁面資源並回傳 gs 名稱；Normal 回 null。
     匯出時 pushGraphicsState + setGraphicsState(name) 包住註解繪製。 */
  var gsCounter = 0;
  function applyBlendMode(doc, page, PDFLib, mode, opacity) {
    mode = normalizeBlendMode(mode);
    if (mode === 'Normal') return null;
    var ctx = doc.context;
    var gs = ctx.obj({
      Type: 'ExtGState', BM: PDFLib.PDFName.of(mode),
      ca: opacity == null ? 1 : opacity, CA: opacity == null ? 1 : opacity,
      AIS: false
    });
    var ref = ctx.register(gs);
    var name = 'GSv9_' + (++gsCounter);
    var resources = page.node.Resources();
    if (!resources) {
      resources = ctx.obj({});
      page.node.set(PDFLib.PDFName.of('Resources'), resources);
    }
    var ext = resources.lookup(PDFLib.PDFName.of('ExtGState'));
    if (!ext) {
      ext = ctx.obj({});
      resources.set(PDFLib.PDFName.of('ExtGState'), ext);
    }
    ext.set(PDFLib.PDFName.of(name), ref);
    return name;
  }

  /* ================= 校對工具 / 自由螢光 ================= */
  var PROOF_TYPES = [
    ['insert', '插入文字'], ['replace', '取代文字'],
    ['delete', '刪除文字'], ['correct', '修正文字']
  ];
  function proofLabel(sub) {
    var hit = PROOF_TYPES.filter(function (p) { return p[0] === sub; })[0];
    return '校對：' + (hit ? hit[1] : sub);
  }
  /* 校對標記的顯示文字（寫入 PDF 與畫面共用） */
  function proofMarkText(ann) {
    var t = String(ann.text || '');
    switch (ann.proofType) {
      case 'insert': return '∧ ' + t;
      case 'replace': return '↔ ' + t;
      case 'delete': return '✕ 刪除';
      case 'correct': return '✓ ' + t;
      default: return t;
    }
  }

  /* ================= 自訂快捷鍵 ================= */
  var SHORTCUT_COMMANDS = [
    { id: 'open', label: '開啟檔案', def: 'Ctrl+O' },
    { id: 'save', label: '原地儲存', def: 'Ctrl+S' },
    { id: 'saveAs', label: '另存新檔', def: 'Ctrl+Shift+S' },
    { id: 'print', label: '列印', def: 'Ctrl+P' },
    { id: 'undo', label: '復原', def: 'Ctrl+Z' },
    { id: 'redo', label: '重做', def: 'Ctrl+Y' },
    { id: 'find', label: '尋找', def: 'Ctrl+F' },
    { id: 'prefs', label: '偏好設定', def: 'Ctrl+K' },
    { id: 'zoomIn', label: '放大', def: 'Ctrl+=' },
    { id: 'zoomOut', label: '縮小', def: 'Ctrl+-' },
    { id: 'nextPage', label: '下一頁', def: 'PageDown' },
    { id: 'prevPage', label: '上一頁', def: 'PageUp' },
    { id: 'toolHand', label: '手形工具', def: 'Ctrl+Shift+H' },
    { id: 'toolSelect', label: '選取工具', def: 'Ctrl+Shift+V' },
    { id: 'toolHighlight', label: '螢光筆', def: 'Ctrl+Shift+L' },
    { id: 'emailDoc', label: '寄送 Email', def: 'Ctrl+Shift+E' },
    { id: 'spellPane', label: '拼字檢查窗格', def: 'Ctrl+Shift+7' }
  ];
  function normalizeCombo(combo) {
    if (!combo) return '';
    var parts = String(combo).split('+').map(function (p) { return p.trim(); }).filter(Boolean);
    var mods = { ctrl: 'Ctrl', control: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Meta', cmd: 'Meta' };
    var out = [], key = '';
    parts.forEach(function (p) {
      var low = p.toLowerCase();
      if (mods[low]) { if (out.indexOf(mods[low]) < 0) out.push(mods[low]); }
      else key = p.length === 1 ? p.toUpperCase() : p;
    });
    var order = ['Ctrl', 'Alt', 'Shift', 'Meta'];
    out.sort(function (a, b) { return order.indexOf(a) - order.indexOf(b); });
    if (key) out.push(key);
    return out.join('+');
  }
  function comboFromEvent(e) {
    var key = e.key;
    if (!key || ['Control', 'Alt', 'Shift', 'Meta'].indexOf(key) >= 0) return '';
    if (key === ' ') key = 'Space';
    else if (key.length === 1) key = key.toUpperCase();
    var parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    parts.push(key);
    return normalizeCombo(parts.join('+'));
  }
  function isBindableCombo(combo) {
    combo = normalizeCombo(combo);
    if (!combo) return false;
    if (/^(Ctrl|Alt|Meta)\+/.test(combo)) return true;
    if (/^F\d{1,2}$/.test(combo)) return true;
    return ['PageDown', 'PageUp', 'Home', 'End'].indexOf(combo) >= 0;
  }
  /* saved: {commandId: combo}；回傳完整對照 + 衝突清單 */
  function resolveShortcuts(saved) {
    saved = saved || {};
    var map = {}, byCombo = {}, conflicts = [];
    SHORTCUT_COMMANDS.forEach(function (c) {
      var combo = normalizeCombo(saved[c.id] != null ? saved[c.id] : c.def);
      map[c.id] = combo;
      if (!combo) return;
      if (byCombo[combo]) conflicts.push({ combo: combo, ids: [byCombo[combo], c.id] });
      else byCombo[combo] = c.id;
    });
    return { map: map, byCombo: byCombo, conflicts: conflicts };
  }
  function findShortcutConflict(saved, commandId, combo) {
    combo = normalizeCombo(combo);
    if (!combo) return null;
    var r = resolveShortcuts(saved);
    var owner = r.byCombo[combo];
    return owner && owner !== commandId ? owner : null;
  }

  /* ================= 寄送 Email ================= */
  function buildMailto(opts) {
    opts = opts || {};
    var to = String(opts.to || '').trim();
    var q = [];
    if (opts.subject) q.push('subject=' + encodeURIComponent(opts.subject));
    if (opts.body) q.push('body=' + encodeURIComponent(opts.body));
    return 'mailto:' + encodeURIComponent(to).replace(/%40/g, '@') +
      (q.length ? '?' + q.join('&') : '');
  }
  function emailFileName(name) {
    var n = String(name || '文件.pdf').replace(/[\\/:*?"<>|]/g, '_');
    if (!/\.pdf$/i.test(n)) n += '.pdf';
    return n;
  }

  /* ================= ICC 色彩管理 ================= */
  var ICC_INTENTS = [
    ['relative', '相對色度'], ['perceptual', '感應式'],
    ['saturation', '飽和度'], ['absolute', '絕對色度']
  ];
  /* 解析 ICC profile header（128 bytes）：簽章 acsp、色彩空間、描述標籤 */
  function parseIccProfile(bytes) {
    if (!bytes || bytes.length < 132) return { ok: false, error: '檔案太小，不是 ICC 設定檔' };
    var s = function (off, len) {
      var out = '';
      for (var i = 0; i < len; i++) out += String.fromCharCode(bytes[off + i]);
      return out;
    };
    if (s(36, 4) !== 'acsp') return { ok: false, error: '缺少 acsp 簽章，不是 ICC 設定檔' };
    var size = (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
    var version = bytes[8] + '.' + (bytes[9] >> 4);
    var deviceClass = s(12, 4).trim();
    var colorSpace = s(16, 4).trim();
    var pcs = s(20, 4).trim();
    var desc = '';
    try {
      var tagCount = (bytes[128] << 24) | (bytes[129] << 16) | (bytes[130] << 8) | bytes[131];
      for (var t = 0; t < Math.min(tagCount, 64); t++) {
        var off = 132 + t * 12;
        if (s(off, 4) === 'desc') {
          var dataOff = (bytes[off + 4] << 24) | (bytes[off + 5] << 16) | (bytes[off + 6] << 8) | bytes[off + 7];
          var type = s(dataOff, 4);
          if (type === 'desc') {
            var len = (bytes[dataOff + 8] << 24) | (bytes[dataOff + 9] << 16) |
              (bytes[dataOff + 10] << 8) | bytes[dataOff + 11];
            desc = s(dataOff + 12, Math.min(len, 128)).replace(/\0.*$/, '');
          } else if (type === 'mluc') {
            var recOff = dataOff + 16;
            var recLen = (bytes[recOff + 4] << 24) | (bytes[recOff + 5] << 16) |
              (bytes[recOff + 6] << 8) | bytes[recOff + 7];
            var recData = (bytes[recOff + 8] << 24) | (bytes[recOff + 9] << 16) |
              (bytes[recOff + 10] << 8) | bytes[recOff + 11];
            var chars = [];
            for (var c = 0; c + 1 < recLen; c += 2)
              chars.push(String.fromCharCode((bytes[dataOff + recData + c] << 8) | bytes[dataOff + recData + c + 1]));
            desc = chars.join('');
          }
          break;
        }
      }
    } catch (e) { /* 描述讀不到不影響嵌入 */ }
    return { ok: true, size: size, version: version, deviceClass: deviceClass,
      colorSpace: colorSpace, pcs: pcs, description: desc.trim(),
      components: colorSpace === 'CMYK' ? 4 : colorSpace === 'GRAY' ? 1 : 3 };
  }
  /* 把 ICC 嵌入為 OutputIntent（可指定意圖寫入 Info）；回傳資訊 */
  function embedOutputIntent(doc, PDFLib, iccBytes, opts) {
    opts = opts || {};
    var info = parseIccProfile(iccBytes);
    if (!info.ok) throw new Error(info.error);
    var name = opts.name || info.description || 'ICC Profile';
    var alt = info.colorSpace === 'CMYK' ? 'DeviceCMYK'
      : info.colorSpace === 'GRAY' ? 'DeviceGray' : 'DeviceRGB';
    var stream = doc.context.flateStream(iccBytes, { N: info.components, Alternate: alt });
    var intent = doc.context.obj({
      Type: 'OutputIntent',
      S: opts.subtype || 'GTS_PDFX',
      OutputConditionIdentifier: PDFLib.PDFString.of(name),
      Info: PDFLib.PDFHexString.fromText(name + '（意圖：' + (opts.intent || 'relative') + '）'),
      RegistryName: PDFLib.PDFString.of('http://www.color.org'),
      DestOutputProfile: doc.context.register(stream)
    });
    doc.catalog.set(PDFLib.PDFName.of('OutputIntents'),
      doc.context.obj([doc.context.register(intent)]));
    return info;
  }
  function readOutputIntents(doc, PDFLib) {
    var out = [];
    try {
      var arr = doc.catalog.lookup(PDFLib.PDFName.of('OutputIntents'));
      if (!arr || !arr.asArray) return out;
      arr.asArray().forEach(function (ref) {
        var d = doc.context.lookup(ref);
        if (!d || !d.get) return;
        var get = function (k) {
          var v = d.lookup(PDFLib.PDFName.of(k));
          return v && v.decodeText ? v.decodeText() : (v ? String(v) : '');
        };
        out.push({ subtype: get('S'), identifier: get('OutputConditionIdentifier'),
          info: get('Info'), hasProfile: !!d.get(PDFLib.PDFName.of('DestOutputProfile')) });
      });
    } catch (e) { /* 讀不到回空 */ }
    return out;
  }

  /* ================= 標籤樹 / 閱讀順序 ================= */
  /* 遞迴讀 StructTreeRoot（深度/數量上限保護） */
  function readStructTree(doc, PDFLib, maxNodes) {
    maxNodes = maxNodes || 500;
    var root = null;
    try { root = doc.catalog.lookup(PDFLib.PDFName.of('StructTreeRoot')); } catch (e) { /* */ }
    if (!root || !root.get) return null;
    var count = 0;
    var pageRefs = doc.getPages().map(function (p) { return String(p.ref); });
    function walk(node, depth) {
      if (!node || depth > 24 || count++ > maxNodes) return null;
      var dict = node;
      if (node && node.get === undefined && doc.context.lookup) dict = doc.context.lookup(node);
      if (!dict || !dict.get) return null;
      var type = dict.lookup(PDFLib.PDFName.of('S'));
      var title = dict.lookup(PDFLib.PDFName.of('T'));
      var alt = dict.lookup(PDFLib.PDFName.of('Alt'));
      var pg = dict.get(PDFLib.PDFName.of('Pg'));
      var item = {
        type: type ? String(type).replace(/^\//, '') : 'StructElem',
        title: title && title.decodeText ? title.decodeText() : '',
        alt: alt && alt.decodeText ? alt.decodeText() : '',
        page: pg ? pageRefs.indexOf(String(pg)) : -1,
        children: []
      };
      var k = dict.get(PDFLib.PDFName.of('K'));
      var kids = [];
      if (k) {
        var kv = doc.context.lookup(k);
        if (kv && kv.asArray) kids = kv.asArray();
        else if (kv && kv.get) kids = [k];
      }
      kids.forEach(function (kid) {
        var child = walk(kid, depth + 1);
        if (child) item.children.push(child);
      });
      return item;
    }
    var tree = walk(root, 0);
    if (tree && !tree.type) tree.type = 'StructTreeRoot';
    return tree;
  }
  /* 由文字行推估閱讀順序區塊：同欄由上而下、雙欄先左後右（XY 分欄） */
  function readingOrderBlocks(lines, pageWidth) {
    var items = (lines || []).filter(function (l) { return l && String(l.text || '').trim(); })
      .map(function (l) {
        return { text: String(l.text).trim(), x: l.x || 0, y: l.y || 0,
          w: l.w || 0, h: l.h || 12, size: l.size || l.h || 12 };
      });
    if (!items.length) return [];
    var mid = (pageWidth || 595) / 2;
    var left = items.filter(function (i) { return i.x + i.w / 2 < mid; });
    var right = items.filter(function (i) { return i.x + i.w / 2 >= mid; });
    var twoCol = left.length >= 2 && right.length >= 2 &&
      items.some(function (i) { return i.w < mid * 0.9; });
    var sortCol = function (arr) {
      return arr.slice().sort(function (a, b) {
        return Math.abs(b.y - a.y) > 4 ? b.y - a.y : a.x - b.x;
      });
    };
    var ordered = twoCol ? sortCol(left).concat(sortCol(right)) : sortCol(items);
    // 合併相鄰同字級行為區塊（間距 < 1.8 倍行高）
    var blocks = [];
    ordered.forEach(function (it) {
      var last = blocks[blocks.length - 1];
      if (last && Math.abs(last.size - it.size) <= 1.5 &&
          last.y - it.y > 0 && last.y - it.y < it.h * 2.2 &&
          Math.abs(last.x - it.x) < 24) {
        last.text += ' ' + it.text;
        last.y = it.y; last.lines++;
      } else {
        blocks.push({ text: it.text, x: it.x, y: it.y, w: it.w, h: it.h,
          size: it.size, lines: 1,
          kind: it.size >= 16 ? 'H1' : it.size >= 13 ? 'H2' : 'P' });
      }
    });
    return blocks.map(function (b, i) {
      b.order = i + 1;
      b.preview = b.text.slice(0, 60);
      return b;
    });
  }
  /* 寫入基本標籤樹：Document > (H/P 元素，含 Pg 與 Alt=預覽文字) + MarkInfo/Lang。
     誠實限制：無 MCID 標記內容對應，非完整 PDF/UA。 */
  function writeBasicTags(doc, PDFLib, pagesBlocks, lang) {
    var ctx = doc.context;
    var pages = doc.getPages();
    var rootRef = ctx.nextRef();
    var elemRefs = [];
    (pagesBlocks || []).forEach(function (blocks, pi) {
      (blocks || []).forEach(function (b) {
        var ref = ctx.nextRef();
        var dict = ctx.obj({
          Type: 'StructElem', S: b.kind || 'P', P: rootRef,
          Pg: pages[Math.min(pi, pages.length - 1)].ref,
          Alt: PDFLib.PDFHexString.fromText(String(b.preview || b.text || '').slice(0, 120))
        });
        ctx.assign(ref, dict);
        elemRefs.push(ref);
      });
    });
    var docElemRef = ctx.nextRef();
    ctx.assign(docElemRef, ctx.obj({
      Type: 'StructElem', S: 'Document', P: rootRef, K: elemRefs
    }));
    // 元素父層改指 Document
    elemRefs.forEach(function (ref) {
      var d = ctx.lookup(ref);
      if (d && d.set) d.set(PDFLib.PDFName.of('P'), docElemRef);
    });
    ctx.assign(rootRef, ctx.obj({
      Type: 'StructTreeRoot', K: docElemRef,
      ParentTreeNextKey: 0
    }));
    doc.catalog.set(PDFLib.PDFName.of('StructTreeRoot'), rootRef);
    doc.catalog.set(PDFLib.PDFName.of('MarkInfo'),
      ctx.register(ctx.obj({ Marked: true })));
    doc.catalog.set(PDFLib.PDFName.of('Lang'),
      PDFLib.PDFString.of(lang || 'zh-Hant'));
    try {
      var vp = doc.catalog.lookup(PDFLib.PDFName.of('ViewerPreferences'));
      if (!vp) {
        doc.catalog.set(PDFLib.PDFName.of('ViewerPreferences'),
          ctx.register(ctx.obj({ DisplayDocTitle: true })));
      }
    } catch (e) { /* ignore */ }
    return elemRefs.length;
  }

  /* ================= 3D 模型樹 ================= */
  /* 掃描文件：3D 註解（/Subtype /3D）、3D 串流（U3D/PRC）、檢視（/3DV 名稱）、
     嵌入的模型檔（stl/obj/u3d/prc）。不做即時渲染。 */
  function scan3D(doc, PDFLib) {
    var models = [], views = [], annots = [];
    var pages = doc.getPages();
    pages.forEach(function (page, pi) {
      try {
        var arr = page.node.lookup(PDFLib.PDFName.of('Annots'));
        if (!arr || !arr.asArray) return;
        arr.asArray().forEach(function (ref) {
          var a = doc.context.lookup(ref);
          if (!a || !a.get) return;
          var sub = a.lookup(PDFLib.PDFName.of('Subtype'));
          if (sub && String(sub) === '/3D') {
            var name = a.lookup(PDFLib.PDFName.of('NM'));
            annots.push({ page: pi, name: name && name.decodeText ? name.decodeText() : '3D 註解' });
            var stream = a.lookup(PDFLib.PDFName.of('3DD'));
            if (stream && stream.dict) {
              var subtype = stream.dict.lookup(PDFLib.PDFName.of('Subtype'));
              models.push({ page: pi, format: subtype ? String(subtype).replace(/^\//, '') : '3D',
                source: '3D 註解串流' });
            }
            var va = a.lookup(PDFLib.PDFName.of('3DV'));
            if (va) {
              var vn = va.get && va.lookup(PDFLib.PDFName.of('XN'));
              views.push({ page: pi, name: vn && vn.decodeText ? vn.decodeText() : '預設檢視' });
            }
          }
        });
      } catch (e) { /* 單頁失敗略過 */ }
    });
    try {
      var names = doc.catalog.lookup(PDFLib.PDFName.of('Names'));
      var ef = names && names.lookup(PDFLib.PDFName.of('EmbeddedFiles'));
      var nameArr = ef && ef.lookup(PDFLib.PDFName.of('Names'));
      if (nameArr && nameArr.asArray) {
        var arr2 = nameArr.asArray();
        for (var i = 0; i + 1 < arr2.length; i += 2) {
          var fn = arr2[i] && arr2[i].decodeText ? arr2[i].decodeText() : '';
          if (/\.(stl|obj|u3d|prc|step|stp|iges|igs)$/i.test(fn))
            models.push({ page: -1, format: fn.split('.').pop().toUpperCase(),
              source: '嵌入檔：' + fn });
        }
      }
    } catch (e) { /* ignore */ }
    return { models: models, views: views, annots: annots };
  }

  /* ================= 拼字檢查窗格 ================= */
  /* 依頁彙整疑似拼錯（英文）；中文不做字典檢查（誠實標示） */
  function spellPaneItems(pageTexts, spellCheckFn, dict) {
    var items = [];
    (pageTexts || []).forEach(function (text, pi) {
      var bad = spellCheckFn(String(text || ''), dict || []);
      bad.forEach(function (b) {
        items.push({ word: b.word, count: b.count, page: pi });
      });
    });
    return items.sort(function (a, b) { return a.page - b.page || b.count - a.count; });
  }
  function suggestWords(word, dictWords) {
    word = String(word || '').toLowerCase();
    var scored = [];
    (dictWords || []).forEach(function (w) {
      w = String(w).toLowerCase();
      if (Math.abs(w.length - word.length) > 2) return;
      var d = levenshtein(word, w);
      if (d <= 2) scored.push({ w: w, d: d });
    });
    return scored.sort(function (a, b) { return a.d - b.d; }).slice(0, 5)
      .map(function (s) { return s.w; });
  }
  function levenshtein(a, b) {
    var m = a.length, n = b.length;
    var dp = [];
    for (var i = 0; i <= m; i++) { dp.push([i]); }
    for (var j = 1; j <= n; j++) dp[0][j] = j;
    for (i = 1; i <= m; i++) for (j = 1; j <= n; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    return dp[m][n];
  }

  var api = {
    BLEND_MODES: BLEND_MODES, normalizeBlendMode: normalizeBlendMode,
    applyBlendMode: applyBlendMode,
    PROOF_TYPES: PROOF_TYPES, proofLabel: proofLabel, proofMarkText: proofMarkText,
    SHORTCUT_COMMANDS: SHORTCUT_COMMANDS, normalizeCombo: normalizeCombo,
    comboFromEvent: comboFromEvent, isBindableCombo: isBindableCombo,
    resolveShortcuts: resolveShortcuts, findShortcutConflict: findShortcutConflict,
    buildMailto: buildMailto, emailFileName: emailFileName,
    ICC_INTENTS: ICC_INTENTS, parseIccProfile: parseIccProfile,
    embedOutputIntent: embedOutputIntent, readOutputIntents: readOutputIntents,
    readStructTree: readStructTree, readingOrderBlocks: readingOrderBlocks,
    writeBasicTags: writeBasicTags, scan3D: scan3D,
    spellPaneItems: spellPaneItems, suggestWords: suggestWords
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.V9Core = api;
})(typeof window !== 'undefined' ? window : globalThis);
