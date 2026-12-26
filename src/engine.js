/* 引擎抽象層（v5）：介面保留 Electron，底層深水區功能逐步換 Rust 核心。
   目前實作：JS（content-rewrite.js / barcode.js），行為已由測試驗證。
   Rust 核心預留介面（sidecar exe，stdin/stdout JSON，一行一請求）：
     {"op":"rewriteContent","content":"<latin1>","eraseRects":[...],"imageAdjusts":[...]}
       -> {"content":"...","erasedPerRect":[...],"adjustedImages":[...]}
     {"op":"encodeBarcode","format":"qr|code128|ean13","text":"..."}
       -> {"kind":"qr","rows":[[...]]} | {"kind":"linear","modules":[...],"text":"..."}
     {"op":"parseVectorShapes","content":"<latin1>"}   // v8 向量形狀解析
       -> {"shapes":[...]}
   選型評估見 ENGINE.md。切換時只需把下方 backend 換成 sidecar 呼叫，
   export-core / renderer 不需改動。 */
(function (global) {
  'use strict';
  var ContentRewrite = global.ContentRewrite ||
    (typeof require !== 'undefined' ? require('./content-rewrite.js') : null);
  var BarcodeCore = global.BarcodeCore ||
    (typeof require !== 'undefined' ? require('./barcode.js') : null);
  var V8Core = global.V8Core ||
    (typeof require !== 'undefined' ? require('./v8-core.js') : null);


  /* v7 向量形狀解析 JS fallback（與 Rust sidecar 同規格）：
     路徑 m/l/c/v/y/h/re + 繪製 S/f/B 等 + CTM q/Q/cm + 顏色/線寬。 */
  function parseVectorShapesJs(content) {
    var toks = [], i = 0, str = String(content || '');
    while (i < str.length) {
      var ch = str[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '%') { while (i < str.length && str[i] !== '\n') i++; continue; }
      if (ch === '(') { var d = 1; i++; while (i < str.length && d > 0) {
        if (str[i] === '\\') i++; else if (str[i] === '(') d++; else if (str[i] === ')') d--; i++; }
        toks.push('(str)'); continue; }
      if (ch === '<') { if (str[i + 1] === '<') { toks.push('<<'); i += 2; }
        else { while (i < str.length && str[i] !== '>') i++; i++; toks.push('<hex>'); } continue; }
      if (ch === '>') { if (str[i + 1] === '>') { toks.push('>>'); i += 2; } else i++; continue; }
      if ('[]{}'.includes(ch)) { toks.push(ch); i++; continue; }
      var start = i;
      while (i < str.length && !/[\s()<>[\]{}/%]/.test(str[i])) i++;
      if (ch === '/') { i = start + 1; while (i < str.length && !/[\s()<>[\]{}/%]/.test(str[i])) i++; }
      if (i > start) toks.push(str.slice(start, i)); else i++;
    }
    var shapes = [], nums = [], path = [], closed = false;
    var ctm = [1, 0, 0, 1, 0, 0], stack = [];
    var stroke = [0, 0, 0], fill = [0, 0, 0], lineWidth = 1;
    var xf = function (x, y) { return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]; };
    var take = function (n) { return nums.length >= n ? nums.splice(nums.length - n, n) : []; };
    toks.forEach(function (tok) {
      var v = parseFloat(tok);
      if (!isNaN(v) && /^[+-]?(\d|\.)/.test(tok)) { nums.push(v); return; }
      switch (tok) {
        case 'q': stack.push([ctm.slice(), stroke, fill, lineWidth]); break;
        case 'Q': { var st = stack.pop(); if (st) { ctm = st[0]; stroke = st[1]; fill = st[2]; lineWidth = st[3]; } break; }
        case 'cm': { var m = take(6); if (m.length === 6) {
          ctm = [m[0] * ctm[0] + m[1] * ctm[2], m[0] * ctm[1] + m[1] * ctm[3],
                 m[2] * ctm[0] + m[3] * ctm[2], m[2] * ctm[1] + m[3] * ctm[3],
                 m[4] * ctm[0] + m[5] * ctm[2] + ctm[4], m[4] * ctm[1] + m[5] * ctm[3] + ctm[5]]; } break; }
        case 'm': case 'l': { var p = take(2); if (p.length === 2) path.push(xf(p[0], p[1])); break; }
        case 'c': { var p2 = take(6); if (p2.length === 6) path.push(xf(p2[4], p2[5])); break; }
        case 'v': case 'y': { var p3 = take(4); if (p3.length === 4) path.push(xf(p3[2], p3[3])); break; }
        case 'h': closed = true; break;
        case 're': { var p4 = take(4); if (p4.length === 4) {
          path.push(xf(p4[0], p4[1]), xf(p4[0] + p4[2], p4[1]),
                    xf(p4[0] + p4[2], p4[1] + p4[3]), xf(p4[0], p4[1] + p4[3]));
          closed = true; } break; }
        case 'w': { var p5 = take(1); if (p5.length) lineWidth = p5[0]; break; }
        case 'RG': { var p6 = take(3); if (p6.length === 3) stroke = p6; break; }
        case 'rg': { var p7 = take(3); if (p7.length === 3) fill = p7; break; }
        case 'G': { var p8 = take(1); if (p8.length) stroke = [p8[0], p8[0], p8[0]]; break; }
        case 'g': { var p9 = take(1); if (p9.length) fill = [p9[0], p9[0], p9[0]]; break; }
        case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'n': {
          if (path.length && tok !== 'n') {
            var xs = path.map(function (q) { return q[0]; }), ys = path.map(function (q) { return q[1]; });
            var minx = Math.min.apply(null, xs), miny = Math.min.apply(null, ys);
            shapes.push({ bbox: [minx, miny, Math.max.apply(null, xs) - minx, Math.max.apply(null, ys) - miny],
              points: path.slice(), closed: closed || ['s', 'b', 'b*'].includes(tok),
              stroke: stroke, fill: fill, lineWidth: lineWidth,
              paint: ['S', 's'].includes(tok) ? 'stroke' : ['f', 'F', 'f*'].includes(tok) ? 'fill' : 'fillStroke' });
          }
          path = []; closed = false; break; }
        default: break;
      }
      if (!['m', 'l', 'c', 'v', 'y', 'h', 're'].includes(tok) && tok[0] !== '/' && tok !== '[' && tok !== ']') nums = [];
    });
    return { shapes: shapes, backend: 'js' };
  }

  var backend = {
    name: 'js',
    rewriteContent: function (content, opts) {
      return ContentRewrite.rewriteContent(content, opts);
    },
    encodeBarcode: function (format, text) {
      return BarcodeCore.encode(format, text);
    },
    parseVectorShapes: function (content) { return parseVectorShapesJs(content); }
  };

  var api = {
    backendName: function () { return backend.name; },
    rewriteContent: function (content, opts) { return backend.rewriteContent(content, opts); },
    /* #151：表單 XObject 內文字殘留偵測用（只解析不改寫） */
    parseContentOps: function (content) {
      return ContentRewrite ? ContentRewrite.parseOps(content) : [];
    },
    encodeBarcode: function (format, text) { return backend.encodeBarcode(format, text); },
    /* v6：線性條碼優先 Rust sidecar（經 preload IPC），失敗 fallback JS。
       QR 維持 JS。回傳 enc 並標記 backend 供顯示/驗證。 */
    encodeBarcodeAsync: async function (format, text) {
      if ((format === 'code128' || format === 'ean13') &&
          typeof window !== 'undefined' && window.api && window.api.rustEngine) {
        try {
          var r = await window.api.rustEngine({ op: 'encodeBarcode', format: format, text: text });
          if (r && r.kind === 'linear' && Array.isArray(r.modules)) {
            r.backend = 'rust';
            return r;
          }
        } catch (e) { /* fallback below */ }
      }
      var enc = backend.encodeBarcode(format, text);
      enc.backend = 'js';
      return enc;
    },
    rustPing: async function () {
      if (typeof window !== 'undefined' && window.api && window.api.rustEngine) {
        try { return await window.api.rustEngine({ op: 'ping' }); } catch (e) { return null; }
      }
      return null;
    },
    parseVectorShapes: function (content) { return backend.parseVectorShapes(content); },
    /* v7：優先 Rust sidecar，失敗 fallback JS（同規格）。 */
    parseVectorShapesAsync: async function (content) {
      if (typeof window !== 'undefined' && window.api && window.api.rustEngine) {
        try {
          var r = await window.api.rustEngine({ op: 'parseVectorShapes', content: content });
          if (r && Array.isArray(r.shapes)) { r.backend = 'rust'; return r; }
        } catch (e) { /* fallback */ }
      }
      return backend.parseVectorShapes(content);
    },
    /* v8 Rust 第 3 步：向量形狀內容串流改寫優先 Rust sidecar，
       失敗 fallback JS（v8-core 同規格）。匯出同步路徑仍用 JS。 */
    rewriteVectorShapes: function (content, edits) {
      var r = V8Core.rewriteVectorShapes(content, edits);
      r.backend = 'js';
      return r;
    },
    rewriteVectorShapesAsync: async function (content, edits) {
      var preferRust = !(typeof window !== 'undefined' && window.AppBridge &&
        window.AppBridge.store && window.AppBridge.store.prefs &&
        window.AppBridge.store.prefs.enginePreferRust === false);
      if (preferRust && typeof window !== 'undefined' && window.api && window.api.rustEngine) {
        try {
          var r = await window.api.rustEngine(
            { op: 'rewriteVectorShapes', content: content, edits: edits });
          if (r && typeof r.content === 'string') { r.backend = 'rust'; return r; }
        } catch (e) { /* fallback */ }
      }
      return api.rewriteVectorShapes(content, edits);
    },
    _setBackendForTest: function (b) { backend = b; }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Engine = api;
})(typeof window !== 'undefined' ? window : globalThis);
