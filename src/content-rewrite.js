/* 內容串流真改寫（v5）：位置式移除文字運算子、定位圖片放置矩陣。
   只處理頁面內容串流中的一般文字/圖片運算子；表單 XObject 內的文字
   不在此範圍（呼叫端保留遮蓋並警告）。原創實作。
   #151：刪除判定看文字運算子的估計墨跡範圍（ink bbox），不只看原點——
   手冊類 PDF 常把原點放在欄位起點、字串前面塞一串空白，真正的字形
   在譯文框內、原點卻在框外，只看原點會刪不到；又只要刪到框內任何
   一個運算子（空白/點線）就被當成全刪成功而不畫遮蓋，存檔重開就
   中英疊字。改為回報每框 erased 與 remaining，呼叫端只在
   erased>0 且 remaining=0 時才認定真移除成功、省略遮蓋。 */
(function (global) {
  'use strict';

  function tokenize(s) {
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
            // inline image 資料：跳到 EI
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

  function mul(m, n2) { // m ∘ n2（先 n2 後 m），PDF 矩陣 [a b c d e f]
    return [
      m[0] * n2[0] + m[2] * n2[1],
      m[1] * n2[0] + m[3] * n2[1],
      m[0] * n2[2] + m[2] * n2[3],
      m[1] * n2[2] + m[3] * n2[3],
      m[0] * n2[4] + m[2] * n2[5] + m[4],
      m[1] * n2[4] + m[3] * n2[5] + m[5]
    ];
  }
  function apply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }
  var IDENT = [1, 0, 0, 1, 0, 0];

  /* ---- 文字寬度估計（無字型 metrics 時的近似，單位 em）----
     只用來估墨跡範圍判定刪除/殘留，不要求排版級精確；寬度寧可
     略高估，讓「框內文字」被判定到，殘留偵測再負責擋下誤判成功。 */
  function charWidthEm(code) {
    if (code === 0x20 || code === 0x09) return 0.278;
    if (code > 0x2e7f) return 1; // CJK 等全形
    var ch = String.fromCharCode(code);
    if ('ilj.,:;\'|!'.indexOf(ch) >= 0) return 0.278;
    if ('ftr()[]{}-'.indexOf(ch) >= 0) return 0.333;
    if (ch === 'm' || ch === 'M') return 0.833;
    if (ch === 'w') return 0.722;
    if (ch === 'W') return 0.944;
    if (code >= 0x30 && code <= 0x39) return 0.556;
    if (code >= 0x41 && code <= 0x5a) return 0.667;
    if (code < 0x20 || code === 0x7f) return 0;
    return 0.5;
  }
  function literalBytes(tok) {
    var s = tok.value.slice(1, -1), out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c !== '\\') { out.push(s.charCodeAt(i) & 0xff); continue; }
      var n = s[++i];
      if (n === undefined) break;
      if (n === 'n') out.push(10);
      else if (n === 'r') out.push(13);
      else if (n === 't') out.push(9);
      else if (n === 'b') out.push(8);
      else if (n === 'f') out.push(12);
      else if (n === '\n') { /* 續行 */ }
      else if (n === '\r') { if (s[i + 1] === '\n') i++; }
      else if (n >= '0' && n <= '7') {
        var oct = n;
        for (var k = 0; k < 2 && s[i + 1] >= '0' && s[i + 1] <= '7'; k++) oct += s[++i];
        out.push(parseInt(oct, 8) & 0xff);
      } else out.push(n.charCodeAt(0) & 0xff);
    }
    return out;
  }
  function hexBytes(tok) {
    var h = tok.value.slice(1, -1).replace(/\s+/g, '');
    if (h.length % 2) h += '0';
    var out = [];
    for (var i = 0; i < h.length; i += 2) out.push(parseInt(h.slice(i, i + 2), 16));
    return out;
  }
  /* 位元組序列 → 字元碼序列。Type0/CID 字型常用 2-byte 碼
     （hex <00010002> 或字串內含大量 \0 高位元組）時以 2-byte 解讀。 */
  function codesOf(bytes) {
    if (bytes.length >= 2 && bytes.length % 2 === 0) {
      var zeroHigh = 0, pairs = bytes.length / 2;
      for (var i = 0; i < bytes.length; i += 2) if (bytes[i] === 0) zeroHigh++;
      if (zeroHigh >= Math.ceil(pairs / 2)) {
        var codes = [];
        for (var j = 0; j < bytes.length; j += 2) codes.push(bytes[j] * 256 + bytes[j + 1]);
        return codes;
      }
    }
    return bytes;
  }
  /* 一個文字運算子的前進量（text space 單位）與墨跡起訖。
     operands: Tj/'/" 的字串，或 TJ 陣列內的字串與調整數值。
     公式（PDF 規格）：tx = ((w0 - TJ/1000) * Tfs + Tc + Tw) * Tz/100，
     Tw 只加在空白字元上。 */
  function textAdvance(operands, st) {
    var pos = 0, inkStart = null, inkEnd = 0, hasInk = false;
    function addCodes(codes) {
      codes.forEach(function (code) {
        var isSpace = code === 0x20 || code === 0x09 || code === 0x3000;
        if (!isSpace && code >= 0x20) {
          if (inkStart === null) inkStart = pos;
          hasInk = true;
        }
        pos += (charWidthEm(code) * st.fontSize + st.charSpace +
          (isSpace ? st.wordSpace : 0)) * st.hScale / 100;
        if (!isSpace && code >= 0x20) inkEnd = pos;
      });
    }
    operands.forEach(function (o) {
      if (o.type === 'string') addCodes(codesOf(literalBytes(o)));
      else if (o.type === 'hex') addCodes(codesOf(hexBytes(o)));
      else if (o.type === 'number') pos += (-o.value / 1000 * st.fontSize) * st.hScale / 100;
    });
    return { advance: pos, inkStart: inkStart === null ? 0 : inkStart,
      inkEnd: hasInk ? inkEnd : pos, hasInk: hasInk };
  }

  /* 解析運算子序列，回傳每個運算子的 operands、範圍與狀態快照 */
  function parseOps(s) {
    var toks = tokenize(s);
    var ops = [], operands = [];
    var ctm = IDENT.slice(), stack = [];
    var lineMat = IDENT.slice(), textMat = IDENT.slice(), leading = 0, fontSize = 12;
    var charSpace = 0, wordSpace = 0, hScale = 100, rise = 0;
    var lastCm = null;
    for (var ti = 0; ti < toks.length; ti++) {
      var t = toks[ti];
      if (t.type !== 'op') { operands.push(t); continue; }
      var nums = operands.filter(function (o) { return o.type === 'number'; })
        .map(function (o) { return o.value; });
      var op = {
        name: t.value, operands: operands,
        start: operands.length ? operands[0].start : t.start, end: t.end,
        ctm: ctm.slice(), lineMat: lineMat.slice(), fontSize: fontSize, lastCm: lastCm
      };
      ops.push(op);
      switch (t.value) {
        case 'q':
          /* 圖形狀態堆疊含文字狀態（Tc/Tw/Tz/TL/Tf 字級/Ts）：
             只存 CTM 會讓 Q 後的文字仍套用 q 內間距/縮放/字級，
             墨跡範圍與前進量全算錯（審查 B3）。文字矩陣不在
             圖形狀態內，不存不還原。 */
          stack.push({ ctm: ctm.slice(), charSpace: charSpace,
            wordSpace: wordSpace, hScale: hScale, leading: leading,
            fontSize: fontSize, rise: rise, lastCm: lastCm });
          break;
        case 'Q': {
          var saved = stack.pop();
          if (saved) {
            ctm = saved.ctm; charSpace = saved.charSpace;
            wordSpace = saved.wordSpace; hScale = saved.hScale;
            leading = saved.leading; fontSize = saved.fontSize;
            rise = saved.rise; lastCm = saved.lastCm;
          } else ctm = IDENT.slice();
          break;
        }
        case 'cm':
          if (nums.length >= 6) { ctm = mul(ctm, nums.slice(0, 6)); lastCm = op; }
          break;
        case 'BT': lineMat = IDENT.slice(); textMat = IDENT.slice(); break;
        case 'Tm':
          if (nums.length >= 6) { lineMat = nums.slice(0, 6); textMat = lineMat.slice(); }
          break;
        case 'Td': case 'TD':
          if (nums.length >= 2) {
            // Td 位移在文字空間：先位移再套 lineMat（含 Tm 縮放），
            // 順序寫反會讓縮放字體的後續行原點算錯、舊字擦不掉（#53）
            lineMat = mul(lineMat, [1, 0, 0, 1, nums[0], nums[1]]);
            textMat = lineMat.slice();
            if (t.value === 'TD') leading = -nums[1];
          }
          break;
        case 'TL': if (nums.length) leading = nums[0]; break;
        case 'Tc': if (nums.length) charSpace = nums[0]; break;
        case 'Tw': if (nums.length) wordSpace = nums[0]; break;
        case 'Tz': if (nums.length) hScale = nums[0]; break;
        case 'Ts': if (nums.length) rise = nums[0]; break;
        case 'T*': case "'": case '"':
          // ' 與 " 先移到下一行才顯示文字，原點要含這次位移
          lineMat = mul(lineMat, [1, 0, 0, 1, 0, -leading]);
          textMat = lineMat.slice();
          if (t.value !== 'T*') op.lineMat = lineMat.slice();
          if (t.value === '"' && nums.length >= 2) {
            wordSpace = nums[0]; charSpace = nums[1];
          }
          break;
        case 'Tf': if (nums.length) fontSize = nums[nums.length - 1]; break;
      }
      if (['Tj', 'TJ', "'", '"'].indexOf(t.value) >= 0) {
        /* 估計墨跡範圍：原點 = 目前 textMat 平移（同行前一個運算子
           已前進的位置）；x 軸向量 = textMat 的 a/b 經 CTM 線性部，
           y 軸向量 = c/d 經 CTM 線性部，前進量與字高以 text space
           單位乘上對應軸向量（Tm 縮放與 Tf 字級兩種寫法都成立）。 */
        var adv = textAdvance(operands, { fontSize: fontSize,
          charSpace: charSpace, wordSpace: wordSpace, hScale: hScale });
        var origin = apply(ctm, textMat[4], textMat[5]);
        var xVec = [ctm[0] * textMat[0] + ctm[2] * textMat[1],
                    ctm[1] * textMat[0] + ctm[3] * textMat[1]];
        var yVec = [ctm[0] * textMat[2] + ctm[2] * textMat[3],
                    ctm[1] * textMat[2] + ctm[3] * textMat[3]];
        var bboxOf = function (x0, x1) {
          var pts = [];
          [x0, x1].forEach(function (xx) {
            [rise - fontSize * 0.3, rise + fontSize * 0.9].forEach(function (yy) {
              pts.push([origin[0] + xVec[0] * xx + yVec[0] * yy,
                        origin[1] + xVec[1] * xx + yVec[1] * yy]);
            });
          });
          var xs = pts.map(function (p) { return p[0]; });
          var ys = pts.map(function (p) { return p[1]; });
          return { x: Math.min.apply(null, xs), y: Math.min.apply(null, ys),
            w: Math.max.apply(null, xs) - Math.min.apply(null, xs),
            h: Math.max.apply(null, ys) - Math.min.apply(null, ys) };
        };
        op.origin = origin;
        op.hasInk = adv.hasInk;
        /* 刪除時等量前進替代用（審查 B1）：記前進量與當下字級/
           水平縮放，改寫端換算成無字形 TJ 調整數值。 */
        op.advance = adv.advance;
        op.showFontSize = fontSize;
        op.showHScale = hScale;
        op.textBbox = bboxOf(adv.inkStart, adv.inkEnd);
        op.textFullBbox = bboxOf(0, adv.advance);
        op.effSize = fontSize * Math.hypot(yVec[0], yVec[1]);
        // 同行下一個運算子從前進後的位置開始（lineMat 不變，Td/T* 仍以行首為準）
        textMat = mul(textMat, [1, 0, 0, 1, adv.advance, 0]);
      }
      op.textMat = textMat.slice();
      op.lineMatAfter = lineMat.slice();
      operands = [];
      if (t.value !== 'cm') { /* lastCm 保留給緊接的 Do 判斷 */ }
    }
    return ops;
  }

  function textOrigin(op) {
    // 文字原點 = 目前 textMat 平移經 CTM 變換（同行前進量已含在內）
    if (op.origin) return op.origin;
    return apply(op.ctm, op.lineMat[4], op.lineMat[5]);
  }
  function rectIntersect(a, b) {
    var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    var h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return { w: Math.max(0, w), h: Math.max(0, h),
      area: Math.max(0, w) * Math.max(0, h) };
  }
  function inRect(pt, r, padX, padY) {
    return pt[0] >= r.x - padX && pt[0] <= r.x + r.w + padX &&
      pt[1] >= r.y - padY && pt[1] <= r.y + r.h + padY;
  }
  function fmtNum(v) {
    var s = (Math.round(v * 1000) / 1000).toString();
    return s === '-0' ? '0' : s;
  }
  /* 刪除文字運算子的等量前進替代（審查 B1）：同行後續運算子的
     原點靠前一個運算子的前進量定位，整段移除會讓倖存文字左移
     （擦前段、後段跟著跑位）。改放無字形的 TJ 調整數值：
     [n] TJ 的前進量 = -n/1000 × 字級 × Tz/100（無字元故不含
     Tc/Tw），反解 n 使前進量與原運算子估計值相等；TJ 只動
     文字矩陣不動行矩陣，後續 T* 仍回行首。' 與 " 還含換行
     （及 " 的 Tw/Tc 設定），替代時一併保留。 */
  function advanceReplacement(op) {
    var prefix = '', statePrefix = '';
    if (op.name === '"') {
      var nums = op.operands.filter(function (o) { return o.type === 'number'; })
        .map(function (o) { return o.value; });
      if (nums.length >= 2)
        statePrefix = fmtNum(nums[0]) + ' Tw ' + fmtNum(nums[1]) + ' Tc ';
      prefix = statePrefix + 'T* ';
    } else if (op.name === "'") prefix = 'T* ';
    var adv = op.advance || 0;
    if (!adv) return prefix.trim();
    var denom = (op.showFontSize || 0) * (op.showHScale || 0);
    if (!denom) {
      /* 字級或水平縮放為 0 時 TJ 無法前進（前進量只剩 Tc/Tw），
         退而以 Tm 直接定位到原運算子結束處的文字矩陣（已含
         ' / " 的換行，不再加 T*）。 */
      var m = op.textMat || IDENT;
      return statePrefix + m.map(fmtNum).join(' ') + ' Tm';
    }
    return prefix + '[' + fmtNum(-adv * 100000 / denom) + '] TJ';
  }
  function placementRect(ctm) {
    var corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(function (p) { return apply(ctm, p[0], p[1]); });
    var xs = corners.map(function (p) { return p[0]; }), ys = corners.map(function (p) { return p[1]; });
    return { x: Math.min.apply(null, xs), y: Math.min.apply(null, ys),
      w: Math.max.apply(null, xs) - Math.min.apply(null, xs),
      h: Math.max.apply(null, ys) - Math.min.apply(null, ys) };
  }

  /* opts: { eraseRects:[{x,y,w,h}], imageAdjusts:[{name, orig:{x,y,w,h}, rect:{x,y,w,h}, rotation}] }
     回傳 { content, erasedTextOps, erasedPerRect:[n...],
            remainingPerRect:[n...]（墨跡與該框重疊但未被刪除的運算子數，
            #151 呼叫端據此決定是否仍須畫遮蓋）,
            imagePlacements:[{name,rect,ctm}], adjustedImages:[name] } */
  function rewriteContent(content, opts) {
    opts = opts || {};
    var eraseRects = opts.eraseRects || [];
    var adjusts = opts.imageAdjusts || [];
    var ops = parseOps(content);
    var replacements = [];
    var erasedPerRect = eraseRects.map(function () { return 0; });
    var remainingPerRect = eraseRects.map(function () { return 0; });
    var placements = [], adjusted = [];
    ops.forEach(function (op) {
      if (['Tj', 'TJ', "'", '"'].indexOf(op.name) >= 0 && eraseRects.length) {
        var pt = textOrigin(op);
        var bbox = op.textBbox || { x: pt[0], y: pt[1], w: 0, h: 0 };
        var bboxArea = Math.max(1, bbox.w * bbox.h);
        var erasedBy = -1, overlaps = [];
        for (var ri = 0; ri < eraseRects.length; ri++) {
          var r = eraseRects[ri];
          var inter = rectIntersect(bbox, r);
          /* 墨跡實質重疊才算殘留：寬 >2pt 且高超過墨跡高三成，
             避免相鄰行/欄的邊緣擦碰誤報、害遮蓋亂畫。 */
          if (op.hasInk && inter.w > 2 && inter.h > bbox.h * 0.3)
            overlaps.push(ri);
          if (erasedBy >= 0) continue;
          var effSize = op.effSize ||
            op.fontSize * Math.hypot(op.lineMat[2], op.lineMat[3]);
          /* 刪除門檻收緊（審查 B4）：舊門檻（墨跡重疊五成、原點
             命中且寬度不超過框寬 1.8 倍）會把延伸到框外鄰欄的
             未譯文字整段刪掉。改為墨跡水平方向須幾乎全在框內
             才刪（只容許寬度估計誤差的容差，垂直容許下降部
             超出框底）；不夠就記 remaining 由遮蓋處理，
             寧可遮蓋不可誤刪鄰欄。 */
          var tolX = Math.max(2, Math.min(6,
            (effSize || op.fontSize || 0) * 0.35));
          var contained = inter.w >= bbox.w - tolX &&
            inter.h >= bbox.h * 0.6 && inter.area >= bboxArea * 0.55;
          /* 原點命中：原點貼近框內、且墨跡左右緣不超出框外
             容差（鄰欄文字起點在框緣、字身在框外者不刪）。 */
          var originHit = inRect(pt, r, 1.5,
            Math.max(3, (effSize || op.fontSize) * 0.3)) &&
            bbox.x >= r.x - tolX && bbox.x + bbox.w <= r.x + r.w + tolX &&
            bbox.w <= r.w + tolX * 2 &&
            bbox.h <= Math.max(r.h, effSize || 0) * 1.6 &&
            (!op.hasInk || contained);
          /* 墨跡判定（#151）：原點在框外（字串前塞空白定位）但
             墨跡幾乎全在框內也刪得到。 */
          var inkHit = op.hasInk && contained;
          if (originHit || inkHit) erasedBy = ri;
        }
        if (erasedBy >= 0) {
          /* 不整段移除：換等量前進替代，同行倖存文字不位移（B1） */
          replacements.push({ start: op.start, end: op.end,
            text: advanceReplacement(op) });
          erasedPerRect[erasedBy]++;
        } else {
          overlaps.forEach(function (ri2) { remainingPerRect[ri2]++; });
        }
      }
      if (op.name === 'Do') {
        var nameTok = op.operands.filter(function (o) { return o.type === 'name'; })[0];
        if (!nameTok) return;
        var rect = placementRect(op.ctm);
        placements.push({ name: nameTok.value, rect: rect, ctm: op.ctm.slice() });
        adjusts.forEach(function (adj) {
          if (adj.name && adj.name !== nameTok.value) return;
          var cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
          var ocx = adj.orig.x + adj.orig.w / 2, ocy = adj.orig.y + adj.orig.h / 2;
          var overlap = Math.max(0, Math.min(rect.x + rect.w, adj.orig.x + adj.orig.w) - Math.max(rect.x, adj.orig.x)) *
            Math.max(0, Math.min(rect.y + rect.h, adj.orig.y + adj.orig.h) - Math.max(rect.y, adj.orig.y));
          var match = Math.hypot(cx - ocx, cy - ocy) < 6 ||
            overlap > 0.7 * Math.min(rect.w * rect.h, adj.orig.w * adj.orig.h);
          if (!match || !op.lastCm) return;
          var rot = (adj.rotation || 0) * Math.PI / 180;
          var cos = Math.cos(rot), sin = Math.sin(rot);
          // 以 ann 矩形為準重寫 cm（假設 cm 前 CTM 為單位矩陣的常見情況；
          // 非單位時仍以絕對矩形近似，呼叫端會驗證放置結果）
          var m = [adj.rect.w * cos, adj.rect.w * sin, -adj.rect.h * sin, adj.rect.h * cos,
            adj.rect.x, adj.rect.y];
          replacements.push({
            start: op.lastCm.start, end: op.lastCm.end,
            text: m.map(function (v) { return Math.round(v * 100) / 100; }).join(' ') + ' cm'
          });
          adjusted.push(nameTok.value);
          adj._matchedName = nameTok.value;
        });
      }
    });
    var edits = replacements.slice()
      .sort(function (a, b) { return b.start - a.start; });
    var out = content;
    edits.forEach(function (e) { out = out.slice(0, e.start) + e.text + out.slice(e.end); });
    return {
      content: out,
      erasedTextOps: erasedPerRect.reduce(function (a, b) { return a + b; }, 0),
      erasedPerRect: erasedPerRect,
      remainingPerRect: remainingPerRect,
      imagePlacements: placements,
      adjustedImages: adjusted
    };
  }

  var api = { tokenize: tokenize, parseOps: parseOps, rewriteContent: rewriteContent,
    placementRect: placementRect, rectIntersect: rectIntersect };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ContentRewrite = api;
})(typeof window !== 'undefined' ? window : globalThis);
