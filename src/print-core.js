/* 繁中 PDF 編輯器 - 列印設定邏輯（瀏覽器與 Node 共用，#58）
   純函式：頁面範圍/子集合/反向/份數順序、紙張、縮放計算、拼版計畫。 */
(function (global) {
  'use strict';
  var PAPERS = {
    a4: { name: 'A4', w: 595.28, h: 841.89, mm: [210, 297] },
    a3: { name: 'A3', w: 841.89, h: 1190.55, mm: [297, 420] },
    a5: { name: 'A5', w: 419.53, h: 595.28, mm: [148, 210] },
    letter: { name: 'Letter', w: 612, h: 792, mm: [216, 279] },
    legal: { name: 'Legal', w: 612, h: 1008, mm: [216, 356] }
  };
  function parseRange(text, total) {
    var out = [];
    String(text || '').split(/[,，]/).forEach(function (part) {
      part = part.trim();
      var m = part.match(/^(\d+)\s*-\s*(\d*)$/);
      if (m) {
        var a = Math.max(1, +m[1]), b = m[2] ? Math.min(total, +m[2]) : total;
        for (var i = a; i <= b; i++) out.push(i - 1);
      } else if (/^\d+$/.test(part)) {
        var v = +part;
        if (v >= 1 && v <= total) out.push(v - 1);
      }
    });
    return out;
  }
  /* opts: {total,current,rangeKind:'all|current|custom',custom,subset:'all|odd|even',
     reverse,copies,collate} -> {indices（選取頁）, order（實際列印頁次含份數）} */
  function pageOrder(opts) {
    var indices;
    if (opts.rangeKind === 'current') indices = [opts.current || 0];
    else if (opts.rangeKind === 'custom') indices = parseRange(opts.custom, opts.total);
    else indices = Array.from({ length: opts.total }, function (_, i) { return i; });
    if (opts.subset === 'odd') indices = indices.filter(function (i) { return i % 2 === 0; });
    if (opts.subset === 'even') indices = indices.filter(function (i) { return i % 2 === 1; });
    if (opts.reverse) indices = indices.slice().reverse();
    var copies = Math.max(1, Math.min(99, opts.copies || 1));
    var order = [];
    if (opts.collate !== false) {
      for (var c = 0; c < copies; c++) order.push.apply(order, indices);
    } else {
      indices.forEach(function (i) { for (var c2 = 0; c2 < copies; c2++) order.push(i); });
    }
    return { indices: indices, order: order };
  }
  function paperDims(paper, orient, pageW, pageH, autoRotate) {
    var p = PAPERS[paper] || PAPERS.a4;
    var w = p.w, h = p.h, mm = p.mm.slice();
    /* #143：使用者明確選直向/橫向就照選的，預設勾選的「自動旋轉」
       不得蓋掉手動方向（舊版選橫向+直向頁仍被旋回直式紙）。
       只有方向選「自動」時，紙張才配合頁面方向，減少縮小。 */
    var landscape;
    if (orient === 'landscape') landscape = true;
    else if (orient === 'portrait') landscape = false;
    else landscape = !!(pageW && pageH && pageW > pageH);
    void autoRotate; // 保留參數相容既有呼叫；方向決定如上
    if (landscape) { var t = w; w = h; h = t; mm = [mm[1], mm[0]]; }
    return { w: w, h: h, mm: mm, name: p.name, landscape: landscape };
  }
  /* 縮放類型：none=實際大小、fit=符合邊界、shrink=拉遠(只縮小不放大)、
     custom=自定義%、tile=分塊(實際大小切多張)、nup=每張多頁、booklet=小冊子 */
  function scaleFor(opts, pageW, pageH, sheetW, sheetH) {
    // 拼版格子只扣外側邊界的一半，避免每格重複扣整圈邊距把小冊子縮太小
    var margin = opts.ignoreMargins ? 0
      : (opts.scaleType === 'nup' || opts.scaleType === 'booklet' ? 18 : 36);
    var availW = sheetW - margin, availH = sheetH - margin;
    var fit = Math.min(availW / pageW, availH / pageH);
    switch (opts.scaleType) {
      case 'none': return 1;
      case 'shrink': return Math.min(1, fit);
      case 'custom': return Math.max(0.05, (opts.zoom || 100) / 100);
      case 'tile': return 1;
      case 'nup': case 'booklet': return fit; // 拼版時再依格子算，這裡給預覽近似
      case 'fit': default: return fit;
    }
  }
  function tileCount(pageW, pageH, sheetW, sheetH, scale) {
    var margin = 36;
    var cols = Math.max(1, Math.ceil(pageW * scale / (sheetW - margin)));
    var rows = Math.max(1, Math.ceil(pageH * scale / (sheetH - margin)));
    return { cols: cols, rows: rows, sheets: cols * rows };
  }
  function bookletOrder(n) {
    var total = Math.ceil(n / 4) * 4, order = [];
    for (var i = 0; i < total / 2; i += 2) order.push(total - 1 - i, i, i + 1, total - 2 - i);
    return order.map(function (x) { return x < n ? x : -1; });
  }
  /* 完整列印計畫：sheets = 每張紙放哪些頁（indices into order） */
  function printPlan(opts, pageSizes) {
    var po = pageOrder(opts);
    var first = pageSizes[po.indices[0]] || { w: 595, h: 842 };
    // 小冊子：兩頁左右拼在同一面，紙張方向必須與頁面相反
    // （直向頁→橫向紙、橫向頁→直向紙），否則預覽/實印都被壓成窄欄。
    // 使用者明確選直向/橫向仍尊重；自動時才依小冊子規則決定。
    var orient = opts.orient;
    if (opts.scaleType === 'booklet' && (!orient || orient === 'auto'))
      orient = first.w > first.h ? 'portrait' : 'landscape';
    var sheet = paperDims(opts.paper, orient, first.w, first.h,
      opts.scaleType === 'booklet' ? false : opts.autoRotate);
    var per = 1, cols = 1, rows = 1;
    if (opts.scaleType === 'nup') { cols = opts.nupCols || 2; rows = opts.nupRows || 2; per = cols * rows; }
    if (opts.scaleType === 'booklet') { cols = 2; rows = 1; per = 2; }
    var order = po.order.slice();
    if (opts.scaleType === 'booklet') {
      // 每份各自拼小冊子，不能把多份頁面混在一起重新排序
      var copies = Math.max(1, Math.min(99, opts.copies || 1));
      var bo = bookletOrder(po.indices.length);
      order = [];
      for (var c = 0; c < copies; c++)
        bo.forEach(function (i) { order.push(i < 0 ? -1 : po.indices[i]); });
    }
    var sheets = [];
    if (opts.scaleType === 'tile') {
      po.order.forEach(function (idx) {
        var ps = pageSizes[idx] || first;
        var tc = tileCount(ps.w, ps.h, sheet.w, sheet.h, 1);
        for (var t = 0; t < tc.sheets; t++)
          sheets.push({ pages: [idx], tile: { index: t, cols: tc.cols, rows: tc.rows } });
      });
    } else {
      for (var s = 0; s < order.length; s += per)
        sheets.push({ pages: order.slice(s, s + per) });
    }
    var scale = scaleFor(opts, first.w, first.h,
      opts.scaleType === 'nup' || opts.scaleType === 'booklet' ? sheet.w / cols : sheet.w,
      opts.scaleType === 'nup' || opts.scaleType === 'booklet' ? sheet.h / rows : sheet.h);
    return {
      indices: po.indices, order: order, sheets: sheets,
      sheet: sheet, cols: cols, rows: rows, perSheet: per,
      scale: scale, scalePercent: Math.round(scale * 100)
    };
  }
  var api = { PAPERS: PAPERS, parseRange: parseRange, pageOrder: pageOrder,
    paperDims: paperDims, scaleFor: scaleFor, tileCount: tileCount,
    bookletOrder: bookletOrder, printPlan: printPlan };
  global.PrintCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
