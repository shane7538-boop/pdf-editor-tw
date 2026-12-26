/* 繁中 PDF 編輯器 v2 - 匯出核心（瀏覽器與 Node 共用）
   座標：一律 PDF 原生座標（原點左下、pt、未旋轉頁面空間）。
   rect 類註解 {x,y,w,h} 左下角；text 類 {x,yTop}。 */
(function (global) {
  'use strict';
  var Engine = global.Engine ||
    (typeof require !== 'undefined' ? require('./engine.js') : null);
  var ContentRewrite = Engine ? { rewriteContent: Engine.rewriteContent,
    parseOps: Engine.parseContentOps } : null;
  var BarcodeCore = Engine ? { encode: Engine.encodeBarcode } : null;
  var V8Core = global.V8Core ||
    (typeof require !== 'undefined' ? require('./v8-core.js') : null);
  var V9Core = global.V9Core ||
    (typeof require !== 'undefined' ? require('./v9-core.js') : null);

  function hexToRgb(PDFLib, hex) {
    if (!/^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(hex || ''))) return PDFLib.rgb(1, 1, 1);
    var h = String(hex || '#000000').replace('#', '');
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    var n = parseInt(h, 16);
    return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }
  function dataUrlToBytes(dataUrl) {
    var b64 = String(dataUrl).split(',')[1] || '';
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function wrapLines(font, text, size, maxWidth) {
    var lines = [];
    String(text || '').split('\n').forEach(function (para) {
      if (!para) { lines.push(''); return; }
      var tokens = para.match(/[A-Za-z0-9][A-Za-z0-9._%+\/-]*|\s+|./g) || [];
      var line = '';
      var push = function () { lines.push(line.replace(/\s+$/, '')); line = ''; };
      tokens.forEach(function (tok) {
        if (/^\s+$/.test(tok)) {
          if (line && font.widthOfTextAtSize(line + ' ', size) <= maxWidth) line += ' ';
          return;
        }
        if (font.widthOfTextAtSize(line + tok, size) <= maxWidth) line += tok;
        else if (!line) {
          for (var i = 0; i < tok.length; i++) {
            if (font.widthOfTextAtSize(line + tok[i], size) > maxWidth && line) push();
            line += tok[i];
          }
        } else { push(); line = tok; }
      });
      if (line || !lines.length) lines.push(line.replace(/\s+$/, ''));
    });
    return lines;
  }
  /* rich text: {bold, align, lineSpacing, bg, borderColor} */
  function sanitizeText(text) {
    // 缺字字元（emoji/RTL/控制字元）以 □ 呈現，避免靜默變成 NUL 豆腐字
    return String(text || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/g, '□')
      .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '□')
      .replace(/[\uD800-\uDFFF]/g, '□');
  }
  function drawTextBlock(page, font, PDFLib, text, x, yTop, size, colorHex, maxWidth, rich) {
    rich = rich || {};
    text = sanitizeText(text);
    size = Math.max(6, Math.min(200, size || 14));
    var lines = maxWidth ? wrapLines(font, text, size, maxWidth) : String(text || '').split('\n');
    var lh = size * (rich.lineSpacing || 1.35);
    // 溢出頁面底部：先縮字，仍放不下則截斷並加提示，避免內容靜默消失
    var avail = yTop - 30;
    while (lines.length * lh > avail && size > 7) {
      size = Math.max(7, size * 0.85);
      lh = size * (rich.lineSpacing || 1.35);
      lines = maxWidth ? wrapLines(font, text, size, maxWidth) : lines;
    }
    if (lines.length * lh > avail && avail > 0) {
      var maxLines = Math.max(1, Math.floor(avail / lh));
      if (lines.length > maxLines) {
        lines = lines.slice(0, maxLines);
        lines[maxLines - 1] = lines[maxLines - 1].slice(0, 40) + '…（內容過長已截斷）';
      }
    }
    // 打字機無固定寬度也要畫背景/邊框：以最長行寬為準；透明背景不畫
    var bgW = maxWidth || Math.max.apply(null, [0].concat(lines.map(function (ln) {
      return font.widthOfTextAtSize(ln, size); })));
    if (rich.bg && rich.bg !== 'transparent' && bgW) {
      page.drawRectangle({ x: x - 3, y: yTop - lines.length * lh - 3, width: bgW + 6, height: lines.length * lh + 6, color: hexToRgb(PDFLib, rich.bg), opacity: rich.opacity == null ? 1 : rich.opacity });
    }
    if (rich.borderColor && bgW) {
      page.drawRectangle({ x: x - 3, y: yTop - lines.length * lh - 3, width: bgW + 6, height: lines.length * lh + 6, borderColor: hexToRgb(PDFLib, rich.borderColor), borderWidth: rich.borderWidth || 1, opacity: 0, borderOpacity: 1 });
    }
    lines.forEach(function (line, i) {
      if (!line) return;
      var lx = x;
      if (maxWidth && rich.align === 'center') lx = x + Math.max(0, (maxWidth - font.widthOfTextAtSize(line, size)) / 2);
      if (maxWidth && rich.align === 'right') lx = x + Math.max(0, maxWidth - font.widthOfTextAtSize(line, size));
      var o = { x: lx, y: yTop - size - i * lh, size: size, font: font, color: hexToRgb(PDFLib, colorHex), opacity: rich.opacity == null ? 1 : rich.opacity };
      /* #151：斜體以 12° 剪切矩陣模擬，套在中文上字形明顯歪斜
         （畫面 canvas 對中文不合成斜體、存檔重開才歪）。中文不剪切，
         保持字形正常；拉丁文字維持斜體剪切。 */
      if (rich.italic && !/[\u3400-\u9fff\uf900-\ufaff]/.test(line))
        o.xSkew = PDFLib.degrees ? PDFLib.degrees(12) : 12;
      if (rich.bold) { o.borderWidth = Math.max(0.4, size * 0.045); o.borderColor = o.color; o.borderOpacity = o.opacity; }
      page.drawText(line, o);
      if (rich.underline) {
        var uw = font.widthOfTextAtSize(line, size);
        page.drawLine({ start: { x: lx, y: o.y - size * 0.12 }, end: { x: lx + uw, y: o.y - size * 0.12 },
          thickness: Math.max(0.6, size * 0.06), color: hexToRgb(PDFLib, colorHex) });
      }
    });
    return lines.length * lh;
  }
  function borderHex(ann) { return /^#[0-9a-f]{6}$/i.test(ann.borderColor || '') ? ann.borderColor : null; }
  function rectsOf(ann) { return ann.rects && ann.rects.length ? ann.rects : [{ x: ann.x, y: ann.y, w: ann.w, h: ann.h }]; }


  function windowCalloutCore() {
    return (typeof window !== 'undefined' && window.CalloutCore) ||
      (typeof globalThis !== 'undefined' && globalThis.CalloutCore) ||
      (typeof require !== 'undefined' ? require('./callout-core.js') : null);
  }
  /* #94 圓點/菱形箭頭頭（匯出，與畫面同一幾何） */
  function drawDotDiamond(page, PDFLib, tip, ang, head, style, color, op, ann, lw) {
    var r = Math.max(3, head * 0.42);
    var cx = tip[0] - Math.cos(ang) * r, cy = tip[1] - Math.sin(ang) * r;
    if (style === 'dot') {
      page.drawEllipse({ x: cx, y: cy, xScale: r, yScale: r,
        color: color, opacity: op });
      return;
    }
    var ux = Math.cos(ang), uy = Math.sin(ang), nx = -uy, ny = ux;
    var pts = [tip, [cx + nx * r * 0.75, cy + ny * r * 0.75],
      [tip[0] - ux * head, tip[1] - uy * head],
      [cx - nx * r * 0.75, cy - ny * r * 0.75]];
    if (page.drawSvgPath) {
      var path = pts.map(function (q, i) {
        return (i ? 'L' : 'M') + q[0] + ' ' + (-q[1]);
      }).join(' ') + ' Z';
      page.drawSvgPath(path, { x: 0, y: 0, color: color, opacity: op,
        borderColor: color, borderWidth: Math.max(0.6, lw * 0.6), borderOpacity: op });
    }
  }
  /* #94 標註引線箭頭頭：樣式/大小與畫面一致 */
  function drawCalloutHead(page, PDFLib, tip, ang, style, head, color, op, ann, lw) {
    if (style === 'none') return;
    if (style === 'dot' || style === 'diamond') {
      drawDotDiamond(page, PDFLib, tip, ang, head, style, color, op, ann, lw);
      return;
    }
    var q1 = [tip[0] - head * Math.cos(ang - Math.PI / 6),
              tip[1] - head * Math.sin(ang - Math.PI / 6)];
    var q2 = [tip[0] - head * Math.cos(ang + Math.PI / 6),
              tip[1] - head * Math.sin(ang + Math.PI / 6)];
    if (style === 'open') {
      page.drawLine({ start: { x: q1[0], y: q1[1] }, end: { x: tip[0], y: tip[1] },
        thickness: lw, color: color, opacity: op });
      page.drawLine({ start: { x: q2[0], y: q2[1] }, end: { x: tip[0], y: tip[1] },
        thickness: lw, color: color, opacity: op });
      return;
    }
    if (page.drawSvgPath) {
      var hp = 'M' + tip[0] + ' ' + (-tip[1]) + ' L' + q1[0] + ' ' + (-q1[1]) +
        ' L' + q2[0] + ' ' + (-q2[1]) + ' Z';
      if (style === 'hollow') {
        page.drawSvgPath(hp, { x: 0, y: 0, borderColor: color,
          borderWidth: lw, borderOpacity: op, opacity: 0 });
      } else {
        page.drawSvgPath(hp, { x: 0, y: 0, color: color, opacity: op });
      }
    }
  }
  async function drawAnnotation(doc, page, ann, ctx) {
    var gsName = null;
    if (V9Core && ann.blendMode && ann.blendMode !== 'Normal') {
      try {
        gsName = V9Core.applyBlendMode(doc, page, ctx.PDFLib, ann.blendMode,
          ann.opacity == null ? 1 : ann.opacity);
        if (gsName) page.pushOperators(ctx.PDFLib.pushGraphicsState(),
          ctx.PDFLib.setGraphicsState(gsName));
      } catch (e) { gsName = null; if (ctx.onWarning) ctx.onWarning('混色模式寫入失敗：' + e.message); }
    }
    try { await drawAnnotationInner(doc, page, ann, ctx); }
    finally {
      if (gsName) { try { page.pushOperators(ctx.PDFLib.popGraphicsState()); } catch (e) { /* */ } }
    }
  }
  async function drawAnnotationInner(doc, page, ann, ctx) {
    var PDFLib = ctx.PDFLib, font = ctx.font;
    var color = hexToRgb(PDFLib, ann.color || '#d32f2f');
    var lw = ann.lineWidth || 2;
    var op = ann.opacity == null ? 1 : ann.opacity;
    // #92 虛線：pdf-lib 無 dash 參數，分段繪製（畫面 setLineDash 一致）
    var segLine = function (x1, y1, x2, y2) {
      if (!ann.dashed) {
        page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 },
          thickness: lw, color: color, opacity: op });
        return;
      }
      var len = Math.hypot(x2 - x1, y2 - y1), n = Math.max(1, Math.floor(len / 9));
      for (var d = 0; d < n; d += 2)
        page.drawLine({ start: { x: x1 + (x2 - x1) * d / n, y: y1 + (y2 - y1) * d / n },
          end: { x: x1 + (x2 - x1) * Math.min(d + 1, n) / n, y: y1 + (y2 - y1) * Math.min(d + 1, n) / n },
          thickness: lw, color: color, opacity: op });
    };
    switch (ann.type) {
      case 'text': case 'typewriter':
        drawTextBlock(page, font, PDFLib, ann.text, ann.x, ann.yTop, ann.size || 16, ann.color || '#000000',
          ann.type === 'typewriter' ? 0 : (ann.w || 0),
          { bold: ann.bold, italic: ann.italic, underline: ann.underline, align: ann.align, lineSpacing: ann.lineSpacing || ann.lineHeight, bg: ann.bg, borderColor: ann.borderColor, borderWidth: ann.lineWidth, opacity: op });
        break;
      case 'cover':
        if (ann.preserveBackground && ctx.erased) {
          // 底色保留：真刪除後不畫底，原底色/分隔線/圖片保留
          if (borderHex(ann)) page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
            borderColor: hexToRgb(PDFLib, ann.borderColor), borderWidth: ann.lineWidth || 1, opacity: 0, borderOpacity: op });
        } else if (ann.preserveBackground && ann.coverRects && ann.coverRects.length) {
          ann.coverRects.forEach(function (r) {
            page.drawRectangle({ x: r.x, y: r.y, width: r.w, height: r.h,
              color: hexToRgb(PDFLib, ann.bg && ann.bg !== 'transparent' ? ann.bg : '#ffffff') });
          });
          if (borderHex(ann)) page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
            borderColor: hexToRgb(PDFLib, ann.borderColor), borderWidth: ann.lineWidth || 1, opacity: 0, borderOpacity: op });
        }
        // 透明背景：真刪除成功不畫底；刪不掉才白底遮舊字，避免新舊疊字
        else if (ann.bg !== 'transparent' || !ctx.erased) page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h, color: hexToRgb(PDFLib, ann.bg === 'transparent' ? '#ffffff' : (ann.bg || '#ffffff')),
          borderColor: borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : undefined, borderWidth: borderHex(ann) ? (ann.lineWidth || 1) : 0, opacity: op, borderOpacity: op });
        else if (borderHex(ann)) page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
          borderColor: hexToRgb(PDFLib, ann.borderColor), borderWidth: ann.lineWidth || 1, opacity: 0, borderOpacity: op });
        drawTextBlock(page, font, PDFLib, ann.text, ann.x + 2, ann.y + ann.h - 2, ann.size || 14, ann.color || '#000000', ann.w - 4,
          { bold: ann.bold, italic: ann.italic, align: ann.align, lineSpacing: ann.lineSpacing || ann.lineHeight, opacity: op });
        break;
      case 'textblock': {
        // 原地編輯區塊：先遮蓋原文，再以區塊寬度換行寫回。
        // 區塊被拖移時原文在 eraseRect 處，也要遮（#53）
        if (ann.cover !== false && ann.bg === 'transparent' && !ctx.erased && ann.eraseRect) {
          // 透明背景但舊字刪不掉：只白底遮原文處，避免新舊疊字
          page.drawRectangle({ x: ann.eraseRect.x, y: ann.eraseRect.y,
            width: ann.eraseRect.w, height: ann.eraseRect.h,
            color: hexToRgb(PDFLib, '#ffffff') });
          if (borderHex(ann)) page.drawRectangle({ x: ann.x - 2, y: ann.y - 2, width: ann.w + 4, height: ann.h + 6,
            borderColor: hexToRgb(PDFLib, ann.borderColor), borderWidth: ann.lineWidth || 1, opacity: 0, borderOpacity: op });
        } else if (ann.preserveBackground && ctx.erased) {
          // 翻譯取代底色保留：舊字真刪除後不畫任何底色矩形，
          // 原警告框底色/表格底色與框線原樣保留（只畫使用者邊框若有）
          if (borderHex(ann)) page.drawRectangle({ x: ann.x - 2, y: ann.y - 2, width: ann.w + 4, height: ann.h + 6,
            borderColor: hexToRgb(PDFLib, ann.borderColor), borderWidth: ann.lineWidth || 1, opacity: 0, borderOpacity: op });
        } else if (ann.preserveBackground && !ctx.erased && ann.eraseRect) {
          // 刪不掉舊字：只以取樣底色遮原文緊貼範圍，不外擴蓋框線/表格線
          (ann.coverRects && ann.coverRects.length ? ann.coverRects : [ann.eraseRect])
            .forEach(function (r) {
              page.drawRectangle({ x: r.x, y: r.y, width: r.w, height: r.h,
                color: hexToRgb(PDFLib, ann.bg && ann.bg !== 'transparent' ? ann.bg : '#ffffff') });
            });
          if (borderHex(ann)) page.drawRectangle({ x: ann.x - 2, y: ann.y - 2, width: ann.w + 4, height: ann.h + 6,
            borderColor: hexToRgb(PDFLib, ann.borderColor), borderWidth: ann.lineWidth || 1, opacity: 0, borderOpacity: op });
        } else if (ann.bg !== 'transparent' && (ann.cover !== false || ann.bg) && (!ctx.erased || ann.bg)) {
          // 真刪除成功也要畫使用者選的背景色（否則存檔後背景消失、畫面存檔不一致）
          if (ann.cover !== false && ann.eraseRect && !ctx.erased) page.drawRectangle({ x: ann.eraseRect.x, y: ann.eraseRect.y,
            width: ann.eraseRect.w, height: ann.eraseRect.h,
            color: hexToRgb(PDFLib, ann.bg || '#ffffff') });
          page.drawRectangle({ x: ann.x - 2, y: ann.y - 2, width: ann.w + 4, height: ann.h + 6,
            color: hexToRgb(PDFLib, ann.bg || '#ffffff'),
            borderColor: borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : undefined,
            borderWidth: borderHex(ann) ? (ann.lineWidth || 1) : 0, opacity: op, borderOpacity: op });
        } else if (borderHex(ann)) {
          page.drawRectangle({ x: ann.x - 2, y: ann.y - 2, width: ann.w + 4, height: ann.h + 6,
            borderColor: hexToRgb(PDFLib, ann.borderColor), borderWidth: ann.lineWidth || 1, opacity: 0, borderOpacity: op });
        }
        drawTextBlock(page, font, PDFLib, ann.text, ann.x, ann.y + ann.h - (ann.size || 14) * 0.25,
          ann.size || 14, ann.color || '#000000', ann.w,
          { bold: ann.bold, italic: ann.italic, underline: ann.underline,
            align: ann.align, lineSpacing: ann.lineSpacing || ann.lineHeight, opacity: op });
        break;
      }
      case 'highlight':
        rectsOf(ann).forEach(function (r) {
          page.drawRectangle({ x: r.x, y: r.y, width: r.w, height: r.h, color: color, opacity: 0.35 * op });
        });
        break;
      case 'underline': case 'strikethrough':
        rectsOf(ann).forEach(function (r) {
          var yy = ann.type === 'underline' ? r.y + 1 : r.y + r.h * 0.45;
          page.drawLine({ start: { x: r.x, y: yy }, end: { x: r.x + r.w, y: yy }, thickness: Math.max(1, lw * 0.7), color: color, opacity: op });
        });
        break;
      case 'rect':
        page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
          borderColor: ann.dashed ? undefined : color, borderWidth: ann.dashed ? 0 : lw,
          opacity: (ann.fill || ann.bg) ? (ann.fillOpacity == null ? 0.5 : ann.fillOpacity) * op : 0, borderOpacity: op,
          color: (ann.fill || ann.bg) ? hexToRgb(PDFLib, ann.fill) : undefined });
        if (ann.dashed) {
          segLine(ann.x, ann.y, ann.x + ann.w, ann.y);
          segLine(ann.x + ann.w, ann.y, ann.x + ann.w, ann.y + ann.h);
          segLine(ann.x + ann.w, ann.y + ann.h, ann.x, ann.y + ann.h);
          segLine(ann.x, ann.y + ann.h, ann.x, ann.y);
        }
        break;
      case 'ellipse':
        page.drawEllipse({ x: ann.x + ann.w / 2, y: ann.y + ann.h / 2, xScale: ann.w / 2, yScale: ann.h / 2,
          borderColor: ann.dashed ? undefined : color, borderWidth: ann.dashed ? 0 : lw,
          opacity: (ann.fill || ann.bg) ? (ann.fillOpacity == null ? 0.5 : ann.fillOpacity) * op : 0, borderOpacity: op,
          color: (ann.fill || ann.bg) ? hexToRgb(PDFLib, ann.fill) : undefined });
        if (ann.dashed) {
          var eprev = null;
          for (var ei = 0; ei <= 48; ei++) {
            var ea = ei / 48 * Math.PI * 2;
            var ep = [ann.x + ann.w / 2 + Math.cos(ea) * ann.w / 2,
                      ann.y + ann.h / 2 + Math.sin(ea) * ann.h / 2];
            if (eprev) segLine(eprev[0], eprev[1], ep[0], ep[1]);
            eprev = ep;
          }
        }
        break;
      case 'polygon': case 'polyline': case 'cloud': {
        var pts = ann.points || [];
        if (ann.fill && ann.type === 'cloud') {
          page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
            color: hexToRgb(PDFLib, ann.fill),
            opacity: (ann.fillOpacity == null ? 0.5 : ann.fillOpacity) * op });
        }
        if (ann.fill && ann.type === 'polygon' && pts.length > 2 && page.drawSvgPath) {
          var path = pts.map(function (q, i) {
            return (i ? 'L' : 'M') + q[0] + ' ' + (-q[1]);
          }).join(' ') + ' Z';
          page.drawSvgPath(path, { x: 0, y: 0, color: hexToRgb(PDFLib, ann.fill),
            opacity: (ann.fillOpacity == null ? 0.5 : ann.fillOpacity) * op });
        }
        if (ann.type === 'cloud') {
          // 雲朵：平滑小弧（與畫面共用 cloudPoints），不要直線鋸齒
          var CCc = windowCalloutCore();
          var cpts = CCc && CCc.cloudPoints
            ? CCc.cloudPoints(ann.x, ann.y, ann.w, ann.h, 7)
            : [[ann.x, ann.y], [ann.x + ann.w, ann.y], [ann.x + ann.w, ann.y + ann.h], [ann.x, ann.y + ann.h]];
          for (var ci = 0; ci < cpts.length; ci++) {
            var cp0 = cpts[ci], cp1 = cpts[(ci + 1) % cpts.length];
            page.drawLine({ start: { x: cp0[0], y: cp0[1] }, end: { x: cp1[0], y: cp1[1] }, thickness: lw, color: color, opacity: op });
          }
          break;
        }
        var seq = ann.type === 'polygon' ? pts.concat(pts.length ? [pts[0]] : []) : pts;
        for (var i = 1; i < seq.length; i++) segLine(seq[i - 1][0], seq[i - 1][1], seq[i][0], seq[i][1]);
        break;
      }
      case 'line': case 'arrow': {
        var p = ann.points;
        var astyle = ann.type === 'arrow' ? (ann.arrowStyle || 'open') : 'line';
        var ang = Math.atan2(p[1][1] - p[0][1], p[1][0] - p[0][0]);
        var alen = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) || 1;
        var drawHead = function (tip, a, style) {
          if (style === 'none') return;
          var head = (12 + lw * 3) * ((windowCalloutCore() || {}).clampArrowSize
            ? windowCalloutCore().clampArrowSize(ann.arrowSize) : 1);
          if (style === 'dot' || style === 'diamond') {
            drawDotDiamond(page, PDFLib, tip, a, head, style, color, op, ann, lw);
            return;
          }
          var q1 = [tip[0] - head * Math.cos(a - Math.PI / 6),
                    tip[1] - head * Math.sin(a - Math.PI / 6)];
          var q2 = [tip[0] - head * Math.cos(a + Math.PI / 6),
                    tip[1] - head * Math.sin(a + Math.PI / 6)];
          if (style === 'open') {
            page.drawLine({ start: { x: q1[0], y: q1[1] }, end: { x: tip[0], y: tip[1] },
              thickness: lw, color: color, opacity: op });
            page.drawLine({ start: { x: q2[0], y: q2[1] }, end: { x: tip[0], y: tip[1] },
              thickness: lw, color: color, opacity: op });
            return;
          }
          if (page.drawSvgPath) {
            var hp = 'M' + tip[0] + ' ' + (-tip[1]) + ' L' + q1[0] + ' ' + (-q1[1]) +
              ' L' + q2[0] + ' ' + (-q2[1]) + ' Z';
            if (style === 'hollow') {
              if (ann.fill) page.drawSvgPath(hp, { x: 0, y: 0,
                color: hexToRgb(PDFLib, ann.fill),
                opacity: (ann.fillOpacity == null ? 0.5 : ann.fillOpacity) * op,
                borderColor: color, borderWidth: lw, borderOpacity: op });
              else page.drawSvgPath(hp, { x: 0, y: 0, borderColor: color,
                borderWidth: lw, borderOpacity: op, opacity: 0 });
            } else {
              page.drawSvgPath(hp, { x: 0, y: 0, color: color, opacity: op });
            }
          }
        };
        if (astyle === 'thick') {
          var headLen = Math.min(alen * 0.45, 16 + lw * 5);
          var hw = Math.max(6, lw * 2.2), sw = hw * 0.42;
          var ux = Math.cos(ang), uy = Math.sin(ang), nx = -uy, ny = ux;
          var bx = p[1][0] - ux * headLen, by = p[1][1] - uy * headLen;
          var tpts = [
            [p[0][0] + nx * sw, p[0][1] + ny * sw], [bx + nx * sw, by + ny * sw],
            [bx + nx * hw, by + ny * hw], p[1],
            [bx - nx * hw, by - ny * hw], [bx - nx * sw, by - ny * sw],
            [p[0][0] - nx * sw, p[0][1] - ny * sw]
          ];
          if (page.drawSvgPath) {
            var tp = tpts.map(function (q, i) {
              return (i ? 'L' : 'M') + q[0] + ' ' + (-q[1]);
            }).join(' ') + ' Z';
            page.drawSvgPath(tp, { x: 0, y: 0,
              color: (ann.fill || ann.bg) ? hexToRgb(PDFLib, ann.fill) : color,
              opacity: ann.fill
                ? Math.max(ann.fillOpacity == null ? 0.5 : ann.fillOpacity, 0.85) * op : op,
              borderColor: color, borderWidth: lw, borderOpacity: op });
          }
        } else if (astyle === 'curved') {
          var mx = (p[0][0] + p[1][0]) / 2, my = (p[0][1] + p[1][1]) / 2;
          var bend = alen * 0.28;
          var cxp = mx + Math.sin(ang) * bend, cyp = my - Math.cos(ang) * bend;
          var prev = p[0];
          for (var ci = 1; ci <= 24; ci++) {
            var t = ci / 24, mt = 1 - t;
            var q = [mt * mt * p[0][0] + 2 * mt * t * cxp + t * t * p[1][0],
                     mt * mt * p[0][1] + 2 * mt * t * cyp + t * t * p[1][1]];
            page.drawLine({ start: { x: prev[0], y: prev[1] }, end: { x: q[0], y: q[1] },
              thickness: lw, color: color, opacity: op });
            prev = q;
          }
          drawHead(p[1], Math.atan2(p[1][1] - cyp, p[1][0] - cxp), 'solid');
        } else {
          segLine(p[0][0], p[0][1], p[1][0], p[1][1]);
          if (ann.type === 'arrow') {
            drawHead(p[1], ang, astyle);
            if (astyle === 'double') drawHead(p[0], ang + Math.PI, 'solid');
          }
        }
        break;
      }
      case 'freehand': {
        var fp = ann.points || [];
        for (var j = 1; j < fp.length; j++) segLine(fp[j - 1][0], fp[j - 1][1], fp[j][0], fp[j][1]);
        break;
      }
      case 'note': {
        if (ann.bg !== 'transparent' || borderHex(ann) || ann.borderColor !== 'none')
          page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
            color: ann.bg === 'transparent' ? undefined : hexToRgb(PDFLib, ann.bg || '#fff59d'),
            borderColor: ann.borderColor === 'none' ? undefined
              : borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : PDFLib.rgb(0.85, 0.7, 0.1),
            borderWidth: ann.borderColor === 'none' ? 0 : (ann.lineWidth || 1),
            opacity: ann.bg === 'transparent' ? 0 : op, borderOpacity: op });
        drawTextBlock(page, font, PDFLib, ann.text, ann.x + 6, ann.y + ann.h - 4, ann.size || 12, ann.textColor || (ann.richText && ann.richText.color) || '#333333', ann.w - 12,
          { bold: ann.bold, italic: ann.italic, align: ann.align, lineSpacing: ann.lineSpacing || ann.lineHeight, opacity: op });
        // #2 富文字：另寫 FreeText 註解的 /RC（XHTML）與 /DA，閱讀器可編輯
        if (ann.richText) {
          var rt = ann.richText;
          var escXml = function (t) { return String(t || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;'); };
          // style/DA 只拼驗證過的值，避免匯入專案等外部資料做 XHTML 注入：
          // size 限有限數值並夾在 UI 允許的 6–72pt；color 只接受 #rgb/#rrggbb。
          var rtSize = Number(rt.size != null ? rt.size : ann.size);
          if (!isFinite(rtSize) || rtSize <= 0) rtSize = 12;
          rtSize = Math.max(6, Math.min(72, rtSize));
          var rtColor = /^#[0-9a-fA-F]{6}$/.test(rt.color || '') ? rt.color.toLowerCase()
            : (/^#[0-9a-fA-F]{3}$/.test(rt.color || '')
              ? '#' + rt.color.slice(1).split('').map(function (ch) { return ch + ch; }).join('').toLowerCase()
              : '#333333');
          var style = 'font-family:Helvetica;font-size:' + rtSize + 'pt;color:' + rtColor;
          var inner = escXml(ann.text).replace(/\n/g, '<br/>');
          if (rt.bold) inner = '<b>' + inner + '</b>';
          if (rt.italic) inner = '<i>' + inner + '</i>';
          var rc = '<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:APIVersion="Acrobat:8.0.0" xfa:spec="2.0.2"><p dir="ltr"><span style="' + style + '">' + inner + '</span></p></body>';
          var c = hexToRgb(PDFLib, rtColor);
          var dict = doc.context.obj({
            Type: 'Annot', Subtype: 'FreeText',
            Rect: [ann.x, ann.y, ann.x + ann.w, ann.y + ann.h],
            Contents: PDFLib.PDFHexString.fromText(ann.text || ''),
            RC: PDFLib.PDFHexString.fromText(rc),
            DA: PDFLib.PDFString.of('/Helv ' + rtSize + ' Tf ' + c.red + ' ' + c.green + ' ' + c.blue + ' rg'),
            F: 4
          });
          var ref = doc.context.register(dict);
          var annots = page.node.lookup(PDFLib.PDFName.of('Annots'));
          if (annots && annots.push) annots.push(ref);
          else page.node.set(PDFLib.PDFName.of('Annots'), doc.context.obj([ref]));
        }
        break;
      }
      case 'callout': {
        // #60 標註：引線折線+箭頭、雲朵/填滿/虛線樣式，存入 PDF 內容
        var CC = windowCalloutCore();
        var tp = ann.points && ann.points[0];
        if (tp && CC) {
          var lp = CC.leaderPoints(tp, ann, ann.leaderShape);
          var leaderStyle = CC.normalizeLeaderStyle
            ? CC.normalizeLeaderStyle(ann.leaderStyle) : 'solid';
          var leaderSeg = function (x1, y1, x2, y2) {
            if (leaderStyle === 'solid') {
              page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 },
                thickness: lw, color: color, opacity: op });
              return;
            }
            var llen = Math.hypot(x2 - x1, y2 - y1);
            var step = leaderStyle === 'dotted' ? 4 : 9;
            var n = Math.max(1, Math.floor(llen / step));
            for (var d = 0; d < n; d += (leaderStyle === 'dotted' ? 1 : 2)) {
              var t0 = d / n, t1 = Math.min(d + (leaderStyle === 'dotted' ? 0.35 : 1), n) / n;
              page.drawLine({ start: { x: x1 + (x2 - x1) * t0, y: y1 + (y2 - y1) * t0 },
                end: { x: x1 + (x2 - x1) * t1, y: y1 + (y2 - y1) * t1 },
                thickness: lw, color: color, opacity: op });
            }
          };
          var curvedLeader = CC.normalizeArrowStyle
            && CC.normalizeArrowStyle(ann.arrowStyle, 'solid') === 'curved';
          if (curvedLeader) {
            var cprev = lp[0];
            for (var ci2 = 1; ci2 <= 20; ci2++) {
              var tt = ci2 / 20, mt2 = 1 - tt;
              var qq = [mt2 * mt2 * lp[0][0] + 2 * mt2 * tt * lp[1][0] + tt * tt * lp[lp.length-1][0],
                        mt2 * mt2 * lp[0][1] + 2 * mt2 * tt * lp[lp.length-1][1] + tt * tt * lp[lp.length-1][1]];
              leaderSeg(cprev[0], cprev[1], qq[0], qq[1]);
              cprev = qq;
            }
          } else for (var li = 1; li < lp.length; li++)
            leaderSeg(lp[li - 1][0], lp[li - 1][1], lp[li][0], lp[li][1]);
          var astyle2 = CC.normalizeArrowStyle
            ? CC.normalizeArrowStyle(ann.arrowStyle, 'solid') : 'solid';
          var head = (10 + lw * 3) * (CC.clampArrowSize
            ? CC.clampArrowSize(ann.arrowSize) : 1) *
            (astyle2 === 'thick' ? 1.45 : 1);
          var ang = Math.atan2(lp[0][1] - lp[1][1], lp[0][0] - lp[1][0]);
          drawCalloutHead(page, PDFLib, tp, ang,
            (astyle2 === 'curved' || astyle2 === 'thick' || astyle2 === 'double')
              ? 'solid' : astyle2, head, color, op, ann, lw);
          if (astyle2 === 'double') {
            var ang2 = Math.atan2(lp[lp.length-1][1] - lp[lp.length-2][1], lp[lp.length-1][0] - lp[lp.length-2][0]);
            drawCalloutHead(page, PDFLib, lp[lp.length-1], ang2, 'solid',
              head, color, op, ann, lw);
          }
        } else if (tp) {
          page.drawLine({ start: { x: tp[0], y: tp[1] }, end: { x: ann.x, y: ann.y + ann.h / 2 }, thickness: lw, color: color, opacity: op });
        }
        var calloutFill = ann.bg === 'transparent' ? null : (ann.bg || ann.fill || null);
        var fillC = calloutFill ? hexToRgb(PDFLib, calloutFill) : PDFLib.rgb(1, 1, 1);
        var calloutBorder = ann.borderColor === 'none' ? null
          : borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : color;
        var annShape = ann.shape || (ann.cloud ? 'cloud' : 'rect');
        if (CC && CC.shapePoints && (annShape !== 'rect' || ann.borderStyle === 'double')) {
          var pts = CC.shapePoints(ann.x, ann.y, ann.w, ann.h, annShape);
          var path = pts.map(function (q, i) {
            return (i ? 'L' : 'M') + ' ' + q[0].toFixed(1) + ' ' + (-q[1]).toFixed(1);
          }).join(' ') + ' Z';
          var bs2 = ann.borderStyle || (ann.dashed ? 'dashed' : 'solid');
          page.drawSvgPath(path, { x: 0, y: 0, color: fillC,
            borderColor: (calloutBorder && bs2 === 'solid' || calloutBorder && bs2 === 'double') ? calloutBorder : undefined,
            borderWidth: calloutBorder && (bs2 === 'solid' || bs2 === 'double') ? lw * (ann.lineWidthMul || 1) : 0,
            opacity: ann.bg === 'transparent' ? 0 : (calloutFill ? 0.85 * op : op), borderOpacity: op });
          if (calloutBorder && (bs2 === 'dashed' || bs2 === 'dotted')) {
            var segLen = bs2 === 'dotted' ? 2 : 7, gapLen = bs2 === 'dotted' ? 4 : 5;
            for (var si = 0; si < pts.length; si++) {
              var p1 = pts[si], p2 = pts[(si + 1) % pts.length];
              var sl = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
              for (var sd = 0; sd < sl; sd += segLen + gapLen) {
                var t1 = sd / sl, t2 = Math.min(sd + segLen, sl) / sl;
                page.drawLine({ start: { x: p1[0] + (p2[0] - p1[0]) * t1, y: p1[1] + (p2[1] - p1[1]) * t1 },
                  end: { x: p1[0] + (p2[0] - p1[0]) * t2, y: p1[1] + (p2[1] - p1[1]) * t2 },
                  thickness: lw * (ann.lineWidthMul || 1), color: calloutBorder, opacity: op });
              }
            }
          }
          if (calloutBorder && bs2 === 'double') {
            var innerPts = CC.shapePoints(ann.x + 3, ann.y + 3, ann.w - 6, ann.h - 6, annShape);
            var innerPath = innerPts.map(function (q, i) {
              return (i ? 'L' : 'M') + ' ' + q[0].toFixed(1) + ' ' + (-q[1]).toFixed(1);
            }).join(' ') + ' Z';
            page.drawSvgPath(innerPath, { x: 0, y: 0, borderColor: calloutBorder,
              borderWidth: lw, opacity: 0, borderOpacity: op });
          }
        } else if (ann.dashed) {
          if (ann.bg !== 'transparent') page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
            color: fillC, opacity: op });
          var dashSeg = function (x1, y1, x2, y2) {
            var len = Math.hypot(x2 - x1, y2 - y1), n = Math.max(1, Math.floor(len / 9));
            for (var d = 0; d < n; d += 2)
              page.drawLine({ start: { x: x1 + (x2 - x1) * d / n, y: y1 + (y2 - y1) * d / n },
                end: { x: x1 + (x2 - x1) * Math.min(d + 1, n) / n, y: y1 + (y2 - y1) * Math.min(d + 1, n) / n },
                thickness: lw, color: color, opacity: op });
          };
          if (calloutBorder) {
            dashSeg(ann.x, ann.y, ann.x + ann.w, ann.y);
            dashSeg(ann.x + ann.w, ann.y, ann.x + ann.w, ann.y + ann.h);
            dashSeg(ann.x + ann.w, ann.y + ann.h, ann.x, ann.y + ann.h);
            dashSeg(ann.x, ann.y + ann.h, ann.x, ann.y);
          }
        } else {
          page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
            color: ann.bg === 'transparent' ? undefined : fillC,
            borderColor: calloutBorder || undefined, borderWidth: calloutBorder ? lw : 0,
            opacity: ann.bg === 'transparent' ? 0 : (calloutFill ? 0.85 * op : op), borderOpacity: op });
        }
        drawTextBlock(page, font, PDFLib, ann.text, ann.x + 8, ann.y + ann.h - 6,
          ann.size || 12, ann.textColor || (calloutFill && !ann.shape ? '#ffffff' : (ann.color || '#000000')), ann.w - 16,
          { bold: ann.bold, italic: ann.italic, align: ann.align, lineSpacing: ann.lineSpacing || ann.lineHeight, opacity: op });
        break;
      }
      case 'stamp': {
        if (ann.dataUrl) {
          var sb = dataUrlToBytes(ann.dataUrl);
          var simg = /image\/png/.test(ann.dataUrl) ? await doc.embedPng(sb) : await doc.embedJpg(sb);
          page.drawImage(simg, { x: ann.x, y: ann.y, width: ann.w, height: ann.h, opacity: op });
          break;
        }
        var stampShapeDraw = function (inset, borderOnly, width) {
          var bx = ann.x + inset, by = ann.y + inset, bw = ann.w - inset * 2, bh = ann.h - inset * 2;
          var bc = borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : color;
          if (ann.shape === 'oval' || ann.shape === 'circle') {
            page.drawEllipse({ x: bx + bw / 2, y: by + bh / 2, xScale: bw / 2, yScale: bh / 2,
              color: borderOnly ? undefined : (ann.bg && ann.bg !== 'transparent' ? hexToRgb(PDFLib, ann.bg) : undefined),
              borderColor: borderOnly ? bc : undefined, borderWidth: borderOnly ? width : 0,
              opacity: borderOnly ? 0 : op, borderOpacity: op });
          } else {
            page.drawRectangle({ x: bx, y: by, width: bw, height: bh,
              color: borderOnly ? undefined : (ann.bg && ann.bg !== 'transparent' ? hexToRgb(PDFLib, ann.bg) : undefined),
              borderColor: borderOnly ? bc : undefined, borderWidth: borderOnly ? width : 0,
              opacity: borderOnly ? 0 : op, borderOpacity: op });
          }
        };
        if (ann.bg && ann.bg !== 'transparent') stampShapeDraw(0, false, 0);
        if (ann.borderColor !== 'none') {
          if (ann.borderStyle === 'dashed') {
            var bc2 = borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : color;
            var dashSeg = function (x1, y1, x2, y2) {
              var len = Math.hypot(x2 - x1, y2 - y1), n = Math.max(2, Math.floor(len / 9));
              for (var d = 0; d < n; d += 2)
                page.drawLine({ start: { x: x1 + (x2 - x1) * d / n, y: y1 + (y2 - y1) * d / n },
                  end: { x: x1 + (x2 - x1) * Math.min(d + 1, n) / n, y: y1 + (y2 - y1) * Math.min(d + 1, n) / n },
                  thickness: lw, color: bc2, opacity: op });
            };
            if (ann.shape === 'oval' || ann.shape === 'circle') stampShapeDraw(0, true, lw);
            else {
              dashSeg(ann.x, ann.y, ann.x + ann.w, ann.y);
              dashSeg(ann.x + ann.w, ann.y, ann.x + ann.w, ann.y + ann.h);
              dashSeg(ann.x + ann.w, ann.y + ann.h, ann.x, ann.y + ann.h);
              dashSeg(ann.x, ann.y + ann.h, ann.x, ann.y);
            }
          } else {
            stampShapeDraw(0, true, lw);
            if (ann.borderStyle === 'double' || !ann.borderStyle) stampShapeDraw(3.5, true, 0.8);
          }
        }
        var lines = String(ann.text || '').split('\n');
        var size = ann.size || 18;
        lines.forEach(function (line, li) {
          var tw = font.widthOfTextAtSize(line, size);
          var o2 = { x: ann.x + (ann.w - tw) / 2, y: ann.y + ann.h / 2 + (lines.length - 1 - li) * size * 1.25 - size * 0.36, size: size, font: font, color: color, opacity: op };
          o2.borderWidth = Math.max(0.5, size * 0.045); o2.borderColor = color; o2.borderOpacity = op;
          page.drawText(line, o2);
        });
        break;
      }
      case 'placeholder': {
        // 簽名/日期放置提示框（虛線框以短線段模擬）
        var dash = function (x1, y1, x2, y2) {
          var len = Math.hypot(x2 - x1, y2 - y1), n = Math.floor(len / 10);
          for (var d = 0; d < n; d += 2) {
            page.drawLine({ start: { x: x1 + (x2 - x1) * d / n, y: y1 + (y2 - y1) * d / n },
              end: { x: x1 + (x2 - x1) * Math.min(d + 1, n) / n, y: y1 + (y2 - y1) * Math.min(d + 1, n) / n },
              thickness: lw, color: borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : color, opacity: op });
          }
        };
        if (ann.bg && ann.bg !== 'transparent')
          page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h,
            color: hexToRgb(PDFLib, ann.bg), opacity: op });
        if (ann.borderColor !== 'none') {
          dash(ann.x, ann.y, ann.x + ann.w, ann.y); dash(ann.x + ann.w, ann.y, ann.x + ann.w, ann.y + ann.h);
          dash(ann.x + ann.w, ann.y + ann.h, ann.x, ann.y + ann.h); dash(ann.x, ann.y + ann.h, ann.x, ann.y);
        }
        drawTextBlock(page, font, PDFLib, ann.text || '請在此簽名', ann.x + 6, ann.y + ann.h - 4, ann.size || 12, ann.color || '#2f6fed', ann.w - 12,
          { bold: ann.bold, italic: ann.italic, align: ann.align, lineSpacing: ann.lineSpacing || ann.lineHeight, opacity: op });
        break;
      }
      case 'measure': {
        var mp = ann.points || [];
        for (var m = 1; m < mp.length; m++) {
          page.drawLine({ start: { x: mp[m - 1][0], y: mp[m - 1][1] }, end: { x: mp[m][0], y: mp[m][1] }, thickness: lw, color: color, opacity: op });
        }
        if (ann.closed && mp.length > 2) {
          page.drawLine({ start: { x: mp[mp.length - 1][0], y: mp[mp.length - 1][1] }, end: { x: mp[0][0], y: mp[0][1] }, thickness: lw, color: color, opacity: op });
        }
        if (ann.text && mp.length) {
          var lx2 = mp.reduce(function (s, q) { return s + q[0]; }, 0) / mp.length;
          var ly2 = mp.reduce(function (s, q) { return s + q[1]; }, 0) / mp.length;
          page.drawRectangle({ x: lx2 - 4, y: ly2 - 4, width: font.widthOfTextAtSize(ann.text, 11) + 8, height: 18, color: PDFLib.rgb(1, 1, 1), opacity: 0.85 });
          page.drawText(ann.text, { x: lx2, y: ly2, size: 11, font: font, color: color });
        }
        break;
      }
      case 'redact':
        page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h, color: PDFLib.rgb(0, 0, 0) });
        break;
      case 'attachment': {
        page.drawRectangle({ x: ann.x, y: ann.y, width: 22, height: 22, color: PDFLib.rgb(1, 0.85, 0.3), borderColor: color, borderWidth: 1 });
        page.drawText('附', { x: ann.x + 4, y: ann.y + 6, size: 12, font: font, color: PDFLib.rgb(0.2, 0.2, 0.2) });
        if (ann.fileDataUrl && doc.attach) {
          try { await doc.attach(dataUrlToBytes(ann.fileDataUrl), ann.fileName || 'attachment.bin', { description: ann.text || '' }); } catch (e) { /* ignore */ }
        }
        break;
      }
      case 'imageedit': {
        // 編輯既有圖片：先以白色遮蓋原圖位置，再寫入新圖（底層原圖物件仍在檔案中，見說明）
        if (ann.orig) page.drawRectangle({ x: ann.orig.x, y: ann.orig.y, width: ann.orig.w, height: ann.orig.h, color: PDFLib.rgb(1, 1, 1) });
        if (ann.dataUrl) {
          var b2 = dataUrlToBytes(ann.dataUrl);
          var img2 = /image\/png/.test(ann.dataUrl) ? await doc.embedPng(b2) : await doc.embedJpg(b2);
          page.drawImage(img2, { x: ann.flipH ? ann.x + ann.w : ann.x, y: ann.y, width: ann.flipH ? -ann.w : ann.w, height: ann.h, opacity: op,
            rotate: ann.rotation ? PDFLib.degrees(ann.rotation) : undefined });
        }
        break;
      }
      case 'image': case 'signature': {
        var bytes = dataUrlToBytes(ann.dataUrl);
        var img = /image\/png/.test(ann.dataUrl) ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        page.drawImage(img, { x: ann.flipH ? ann.x + ann.w : ann.x, y: ann.y, width: ann.flipH ? -ann.w : ann.w, height: ann.h, opacity: op,
          rotate: ann.rotation ? PDFLib.degrees(ann.rotation) : undefined });
        break;
      }
      case 'barcode': {
        if (!BarcodeCore) throw new Error('條碼模組未載入');
        var enc = (ann.modules && ann.modules.length) ? { kind: 'linear', modules: ann.modules } : BarcodeCore.encode(ann.format || 'qr', ann.text || '');
        page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h, color: PDFLib.rgb(1, 1, 1) });
        if (enc.kind === 'qr') {
          var n = enc.rows.length, quiet = 2;
          var cell = Math.min(ann.w, ann.h) / (n + quiet * 2);
          var ox = ann.x + (ann.w - cell * n) / 2, oy = ann.y + (ann.h - cell * n) / 2;
          enc.rows.forEach(function (row, r) {
            var run = 0;
            for (var c = 0; c <= n; c++) {
              if (c < n && row[c]) run++;
              else if (run) {
                page.drawRectangle({ x: ox + (c - run) * cell, y: oy + (n - 1 - r) * cell,
                  width: run * cell, height: cell, color: color });
                run = 0;
              }
            }
          });
        } else {
          var mods = enc.modules, quietM = 10;
          var mw = ann.w / (mods.length + quietM * 2);
          var textH = ann.showText === false ? 0 : Math.min(16, ann.h * 0.22);
          var run2 = 0;
          for (var mi = 0; mi <= mods.length; mi++) {
            if (mi < mods.length && mods[mi]) run2++;
            else if (run2) {
              page.drawRectangle({ x: ann.x + (quietM + mi - run2) * mw, y: ann.y + textH,
                width: run2 * mw, height: ann.h - textH, color: color });
              run2 = 0;
            }
          }
          if (textH) {
            var label = enc.text, ls = Math.min(12, textH);
            page.drawText(label, { x: ann.x + Math.max(0, (ann.w - font.widthOfTextAtSize(label, ls)) / 2),
              y: ann.y + 2, size: ls, font: font, color: PDFLib.rgb(0, 0, 0) });
          }
        }
        break;
      }
      case 'freehighlight': {
        var hp = ann.points || [];
        var hw = ann.lineWidth || 14;
        for (var hj = 1; hj < hp.length; hj++) {
          page.drawLine({ start: { x: hp[hj - 1][0], y: hp[hj - 1][1] },
            end: { x: hp[hj][0], y: hp[hj][1] }, thickness: hw, color: color,
            opacity: 0.35 * op, lineCap: PDFLib.LineCapStyle ? PDFLib.LineCapStyle.Round : undefined });
        }
        break;
      }
      case 'proof': {
        var mark = V9Core ? V9Core.proofMarkText(ann) : (ann.text || '');
        if (ann.bg && ann.bg !== 'transparent')
          page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w || 40, height: ann.h || 12,
            color: hexToRgb(PDFLib, ann.bg), opacity: op });
        var proofBorder = ann.borderColor === 'none' ? null
          : borderHex(ann) ? hexToRgb(PDFLib, ann.borderColor) : color;
        if (ann.proofType === 'delete' || ann.proofType === 'replace' || ann.proofType === 'correct') {
          page.drawLine({ start: { x: ann.x, y: ann.y + (ann.h || 12) / 2 },
            end: { x: ann.x + (ann.w || 40), y: ann.y + (ann.h || 12) / 2 },
            thickness: Math.max(1.2, lw), color: color, opacity: op });
          if (proofBorder) page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w || 40, height: ann.h || 12,
            borderColor: proofBorder, borderWidth: lw, opacity: 0, borderOpacity: op });
        } else {
          // 插入：插入點 caret（∧）
          page.drawLine({ start: { x: ann.x - 5, y: ann.y }, end: { x: ann.x, y: ann.y + 10 },
            thickness: Math.max(1.2, lw), color: color, opacity: op });
          page.drawLine({ start: { x: ann.x, y: ann.y + 10 }, end: { x: ann.x + 5, y: ann.y },
            thickness: Math.max(1.2, lw), color: color, opacity: op });
        }
        if (mark) drawTextBlock(page, font, PDFLib, mark, ann.x + 6,
          ann.y + (ann.h || 12) + (ann.size || 12) + 2, ann.size || 12,
          ann.color || '#c62828', 260, { bg: ann.bg === 'transparent' ? 'transparent' : (ann.bg || '#ffffff'), opacity: op });
        break;
      }
      case 'link': case 'formfield':
        break; // 由 buildPdf 另外處理（真連結/真欄位）；壓平模式在 buildPdf 畫值
    }
  }

  function addLinkAnnotation(doc, page, ann, targetPage) {
    var PDFLib = ctxLib;
    var context = doc.context;
    var annot = context.flateStream('', {});
    var dict = annot.dict;
    dict.set(PDFLib.PDFName.of('Type'), PDFLib.PDFName.of('Annot'));
    dict.set(PDFLib.PDFName.of('Subtype'), PDFLib.PDFName.of('Link'));
    dict.set(PDFLib.PDFName.of('Rect'), context.obj([ann.x, ann.y, ann.x + ann.w, ann.y + ann.h]));
    dict.set(PDFLib.PDFName.of('Border'), context.obj([0, 0, 0]));
    if (ann.url) {
      var action = context.obj({ Type: 'Action', S: 'URI', URI: PDFLib.PDFString.of(ann.url) });
      dict.set(PDFLib.PDFName.of('A'), action);
    } else if (targetPage) {
      dict.set(PDFLib.PDFName.of('Dest'), context.obj([targetPage.ref, PDFLib.PDFName.of('XYZ'), null, null, null]));
    }
    var ref = context.register(annot);
    var annots = page.node.lookup(PDFLib.PDFName.of('Annots'));
    if (annots && annots.push) annots.push(ref);
    else page.node.set(PDFLib.PDFName.of('Annots'), context.obj([ref]));
  }
  var ctxLib = null;

  async function getFormFields(PDFLib, bytes) {
    var doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    var pages = doc.getPages();
    var fields = [];
    try {
      doc.getForm().getFields().forEach(function (field) {
        // 型別偵測用 /FT 字典（minified bundle 的 constructor.name 不可靠，QA S1-5）
        var type = 'textfield';
        try {
          var ft = field.acroField.dict.lookup(PDFLib.PDFName.of('FT'));
          var ftName = ft ? ft.asString().replace('/', '') : '';
          var ffObj = field.acroField.dict.lookup(PDFLib.PDFName.of('Ff'));
          var ff = ffObj && ffObj.asNumber ? ffObj.asNumber() : 0;
          if (ftName === 'Tx') type = 'textfield';
          else if (ftName === 'Btn') type = (ff & (1 << 15)) ? 'radiogroup' : ((ff & (1 << 16)) ? 'button' : 'checkbox');
          else if (ftName === 'Ch') type = (ff & (1 << 17)) ? 'dropdown' : 'optionlist';
          else if (ftName === 'Sig') type = 'signature';
        } catch (e) { /* 預設文字欄位 */ }
        var value = '';
        try {
          if (type === 'textfield') value = field.getText() || '';
          else if (type === 'checkbox') value = field.isChecked();
          else if (type === 'dropdown' || type === 'optionlist') value = (field.getSelected() || [])[0] || '';
          else if (type === 'radiogroup') value = field.getSelected() || '';
        } catch (e) { /* ignore */ }
        var widgets = [];
        try {
          field.acroField.getWidgets().forEach(function (w) {
            var rect = w.getRectangle();
            var pageRef = w.P();
            var pageIndex = -1;
            pages.forEach(function (p, i) { if (pageRef && p.ref === pageRef) pageIndex = i; });
            widgets.push({ pageIndex: pageIndex, x: rect.x, y: rect.y, w: rect.width, h: rect.height });
          });
        } catch (e) { /* ignore */ }
        var options = [];
        try { if (field.getOptions) options = field.getOptions(); } catch (e) { /* ignore */ }
        var readOnly = false, required = false, multiline = false, maxLength = 0;
        try { readOnly = !!(field.isReadOnly && field.isReadOnly()); } catch (e) { /* ignore */ }
        try { required = !!(field.isRequired && field.isRequired()); } catch (e) { /* ignore */ }
        try { multiline = !!(field.isMultiline && field.isMultiline()); } catch (e) { /* ignore */ }
        try { maxLength = (field.getMaxLength && field.getMaxLength()) || 0; } catch (e) { /* ignore */ }
        fields.push({ name: field.getName(), type: type, value: value, options: options,
          widgets: widgets, readOnly: readOnly, required: required,
          multiline: multiline, maxLength: maxLength });
      });
    } catch (e) { /* 無表單 */ }
    return fields;
  }

  function drawFormValues(page, font, PDFLib, fields, values, srcPageIndex) {
    (fields || []).forEach(function (f) {
      if (!(f.name in (values || {}))) return;
      var v = values[f.name];
      f.widgets.forEach(function (w) {
        if (w.pageIndex !== srcPageIndex) return;
        if (f.type === 'checkbox') {
          if (v) {
            page.drawLine({ start: { x: w.x + 2, y: w.y + 2 }, end: { x: w.x + w.w - 2, y: w.y + w.h - 2 }, thickness: 2, color: PDFLib.rgb(0, 0, 0.8) });
            page.drawLine({ start: { x: w.x + 2, y: w.y + w.h - 2 }, end: { x: w.x + w.w - 2, y: w.y + 2 }, thickness: 2, color: PDFLib.rgb(0, 0, 0.8) });
          }
        } else if (v) {
          var size = Math.max(9, Math.min(14, w.h - 4));
          drawTextBlock(page, font, PDFLib, String(v), w.x + 3, w.y + w.h - 2, size, '#0000aa', w.w - 6);
        }
      });
    });
  }

  /* 建立真 AcroForm 欄位（v7 深化）。defs: [{name,fieldType(text/checkbox/dropdown/listbox/
     radiogroup/button/signature),x,y,w,h,page,options,defaultValue,required,readOnly,fontSize,
     multiline,password,comb,maxLength,align,borderColor,bgColor,textColor,borderWidth,
     format,calc,validate,tooltip}] */
  function createSignatureField(doc, PDFLib, name, page, d) {
    var ctx = doc.context;
    var widget = ctx.obj({});
    widget.set(PDFLib.PDFName.of('Type'), PDFLib.PDFName.of('Annot'));
    widget.set(PDFLib.PDFName.of('Subtype'), PDFLib.PDFName.of('Widget'));
    widget.set(PDFLib.PDFName.of('FT'), PDFLib.PDFName.of('Sig'));
    widget.set(PDFLib.PDFName.of('T'), PDFLib.PDFHexString.fromText(name));
    widget.set(PDFLib.PDFName.of('Rect'), ctx.obj([d.x, d.y, d.x + d.w, d.y + d.h]));
    widget.set(PDFLib.PDFName.of('F'), PDFLib.PDFNumber.of(4));
    widget.set(PDFLib.PDFName.of('P'), page.ref);
    var bs = ctx.obj({}); bs.set(PDFLib.PDFName.of('W'), PDFLib.PDFNumber.of(1));
    bs.set(PDFLib.PDFName.of('S'), PDFLib.PDFName.of('S'));
    widget.set(PDFLib.PDFName.of('BS'), bs);
    var mk = ctx.obj({});
    mk.set(PDFLib.PDFName.of('BC'), ctx.obj([0.2, 0.4, 0.9]));
    mk.set(PDFLib.PDFName.of('BG'), ctx.obj([0.95, 0.97, 1]));
    widget.set(PDFLib.PDFName.of('MK'), mk);
    var ref = ctx.register(widget);
    var annots = page.node.lookup(PDFLib.PDFName.of('Annots'));
    if (!annots) { annots = ctx.obj([]); page.node.set(PDFLib.PDFName.of('Annots'), annots); }
    annots.push(ref);
    var acroRef = doc.catalog.lookup(PDFLib.PDFName.of('AcroForm'));
    var acro;
    if (acroRef) { acro = doc.catalog.lookup(PDFLib.PDFName.of('AcroForm'), PDFLib.PDFDict); }
    if (!acro) {
      acro = ctx.obj({}); acro.set(PDFLib.PDFName.of('Fields'), ctx.obj([]));
      doc.catalog.set(PDFLib.PDFName.of('AcroForm'), ctx.register(acro));
    }
    var fields = acro.lookup(PDFLib.PDFName.of('Fields'), PDFLib.PDFArray);
    if (fields) fields.push(ref);
    var sigFlags = acro.lookup(PDFLib.PDFName.of('SigFlags'));
    var cur = sigFlags && sigFlags.asNumber ? sigFlags.asNumber() : 0;
    acro.set(PDFLib.PDFName.of('SigFlags'), PDFLib.PDFNumber.of(cur | 3));
    return ref;
  }
  function rgbArr(hex) {
    var h = String(hex || '').replace('#', '');
    if (h.length !== 6) return null;
    var n = parseInt(h, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  function applyFieldAppearance(PDFLib, field, d, context) {
    try {
      var widgets = field.acroField.getWidgets ? field.acroField.getWidgets() : [];
      widgets.forEach(function (w) {
        var dict = w.dict;
        var bs = dict.lookup(PDFLib.PDFName.of('BS'));
        if (!bs) { bs = context.obj({}); dict.set(PDFLib.PDFName.of('BS'), bs); }
        bs.set(PDFLib.PDFName.of('W'), PDFLib.PDFNumber.of(d.borderWidth == null ? 1 : d.borderWidth));
        bs.set(PDFLib.PDFName.of('S'), PDFLib.PDFName.of('S'));
        var mk = dict.lookup(PDFLib.PDFName.of('MK'));
        if (!mk) { mk = context.obj({}); dict.set(PDFLib.PDFName.of('MK'), mk); }
        var bc = rgbArr(d.borderColor), bg = rgbArr(d.bgColor);
        if (bc) mk.set(PDFLib.PDFName.of('BC'), context.obj(bc));
        if (bg) mk.set(PDFLib.PDFName.of('BG'), context.obj(bg));
      });
      if (d.tooltip) field.acroField.dict.set(PDFLib.PDFName.of('TU'), PDFLib.PDFHexString.fromText(d.tooltip));
    } catch (e) { /* 外觀失敗不中斷 */ }
  }
  function createFormFields(doc, PDFLib, font, defs, values) {
    var V7 = global.V7Core || (typeof require !== 'undefined' ? require('./v7-core.js') : null);
    var form = doc.getForm();
    var used = {};
    try { form.getFields().forEach(function (f) { used[f.getName()] = true; }); } catch (e) { /* ignore */ }
    var created = [];
    (defs || []).forEach(function (d) {
      if (d.page == null || d.page < 0 || d.page >= doc.getPageCount()) return;
      var page = doc.getPage(d.page);
      if (!page) return;
      var name = d.name || '欄位';
      if (used[name] && d.fieldType !== 'radiogroup') {
        var n = 2; while (used[name + '_' + n]) n++;
        name = name + '_' + n;
      }
      var val = values && (d.name in values) ? values[d.name] : d.defaultValue;
      try {
        if (d.fieldType === 'signature') {
          createSignatureField(doc, PDFLib, name, page, d);
          used[name] = true; created.push(name); return;
        }
        var field = null;
        var addOpts = { x: d.x, y: d.y, width: d.w, height: d.h, font: font };
        if (d.borderWidth != null) addOpts.borderWidth = d.borderWidth;
        var bc2 = rgbArr(d.borderColor), bg2 = rgbArr(d.bgColor), tc2 = rgbArr(d.textColor);
        if (bc2) addOpts.borderColor = PDFLib.rgb(bc2[0], bc2[1], bc2[2]);
        if (bg2) addOpts.backgroundColor = PDFLib.rgb(bg2[0], bg2[1], bg2[2]);
        if (tc2) addOpts.textColor = PDFLib.rgb(tc2[0], tc2[1], tc2[2]);
        if (d.fieldType === 'checkbox') {
          field = form.createCheckBox(name);
          field.addToPage(page, addOpts);
          if (val === true || val === 'true' || val === '是' || val === 'yes' || val === 'on' || val === '1' || val === 1) field.check();
        } else if (d.fieldType === 'dropdown' || d.fieldType === 'listbox') {
          field = d.fieldType === 'dropdown' ? form.createDropdown(name) : form.createOptionList(name);
          field.addOptions(d.options && d.options.length ? d.options : ['選項1', '選項2']);
          field.addToPage(page, addOpts);
          if (field.setFontSize && d.fontSize) field.setFontSize(d.fontSize);
          if (val && (d.options || []).includes(String(val))) { try { field.select(String(val)); } catch (e) { /* ignore */ } }
        } else if (d.fieldType === 'radiogroup') {
          var existing = null;
          try { existing = form.getRadioGroup(name); } catch (e) { /* ignore */ }
          field = existing || form.createRadioGroup(name);
          field.addOptionToPage(d.option || '選項', page, { x: d.x, y: d.y, width: d.w, height: d.h });
          if (val && val === d.option) { try { field.select(d.option); } catch (e) { /* ignore */ } }
        } else if (d.fieldType === 'button' || d.fieldType === 'image') {
          field = form.createButton(name);
          field.addToPage(d.fieldType === 'image' ? '' : (d.defaultValue || name), page, addOpts);
          if (d.fieldType === 'image') {
            field.acroField.dict.set(PDFLib.PDFName.of('TU'),
              PDFLib.PDFHexString.fromText('圖片欄位（點選更換圖片）'));
          }
        } else if (d.fieldType === 'barcode') {
          field = form.createTextField(name);
          field.addToPage(page, addOpts);
          if (d.fontSize) field.setFontSize(d.fontSize);
          var bcVal = val ? String(val) : (d.defaultValue || '');
          if (bcVal) field.setText(bcVal);
          field.acroField.dict.set(PDFLib.PDFName.of('TU'),
            PDFLib.PDFHexString.fromText('條碼欄位 ' + (d.barcodeFormat || 'code128')));
          /* 條碼外觀直接繪入頁面（值變更後需重新產生外觀） */
          if (bcVal && BarcodeCore) {
            try {
              var enc = BarcodeCore.encode(d.barcodeFormat || 'code128', bcVal);
              if (enc.kind === 'linear' && enc.modules && enc.modules.length) {
                var mw = d.w / enc.modules.length;
                enc.modules.forEach(function (bit, mi) {
                  if (bit) page.drawRectangle({ x: d.x + mi * mw, y: d.y + 4,
                    width: Math.max(0.4, mw), height: Math.max(6, d.h - 14),
                    color: PDFLib.rgb(0, 0, 0) });
                });
              } else if (enc.kind === 'qr' && enc.rows) {
                var cell = Math.min(d.w, d.h) / enc.rows.length;
                enc.rows.forEach(function (row, ry) {
                  row.forEach(function (bit, rx) {
                    if (bit) page.drawRectangle({ x: d.x + rx * cell,
                      y: d.y + d.h - (ry + 1) * cell, width: cell, height: cell,
                      color: PDFLib.rgb(0, 0, 0) });
                  });
                });
              }
            } catch (e) { /* 條碼值不合格式時只留欄位 */ }
          }
        } else {
          field = form.createTextField(name);
          if (d.multiline) field.enableMultiline();
          if (d.password && field.enablePassword) field.enablePassword();
          if (d.comb && field.enableCombing) field.enableCombing();
          if (d.maxLength && field.setMaxLength) field.setMaxLength(d.maxLength);
          if (d.align && field.setAlignment && PDFLib.TextAlignment) {
            field.setAlignment(d.align === 'center' ? PDFLib.TextAlignment.Center :
              d.align === 'right' ? PDFLib.TextAlignment.Right : PDFLib.TextAlignment.Left);
          }
          field.addToPage(page, addOpts);
          if (d.fontSize) field.setFontSize(d.fontSize);
          if (val) field.setText(String(val));
        }
        if (field) {
          if (d.required && field.enableRequired) field.enableRequired();
          if (d.readOnly && field.enableReadOnly) field.enableReadOnly();
          /* 格式/驗證/計算動作（表單 JavaScript）：F=格式、V=驗證、C=計算 */
          if (V7) {
            var fmtJs = d.formatScript || (d.format ? V7.formatScript(d.format) : '');
            var valJs = d.validate || (d.validateExpr ? V7.validateScript(d.validateExpr) : '');
            var calcJs = d.calc || (d.calcExpr ? V7.calcScript(d.calcExpr) : '');
            if (fmtJs) setFieldScript(PDFLib, field, 'F', fmtJs, doc.context);
            if (valJs) setFieldScript(PDFLib, field, 'V', valJs, doc.context);
            if (calcJs) setFieldScript(PDFLib, field, 'C', calcJs, doc.context);
          } else {
            if (d.calc) setFieldScript(PDFLib, field, 'C', d.calc, doc.context);
            if (d.validate) setFieldScript(PDFLib, field, 'V', d.validate, doc.context);
          }
          applyFieldAppearance(PDFLib, field, d, doc.context);
          used[name] = true;
          created.push(name);
        }
      } catch (e) { /* 單一欄位失敗不中斷整份匯出 */ }
    });
    /* 逐欄位更新外觀；簽名欄位無外觀更新（updateFieldAppearances 會壞掉其 Kids） */
    try {
      form.getFields().forEach(function (f) {
        try {
          var ft = f.acroField.dict.lookup(PDFLib.PDFName.of('FT'));
          if (ft && ft.toString() === '/Sig') return;
          if (f.updateAppearances) f.updateAppearances(font);
        } catch (e) { /* ignore */ }
      });
    } catch (e) { /* ignore */ }
    return created;
  }
  function setFieldScript(PDFLib, field, kind, script, context) {
    try {
      var dict = field.acroField.dict;
      var aa = dict.lookup(PDFLib.PDFName.of('AA'));
      if (!aa) { aa = context.obj({}); dict.set(PDFLib.PDFName.of('AA'), aa); }
      aa.set(PDFLib.PDFName.of(kind), context.obj({
        Type: 'Action', S: 'JavaScript', JS: PDFLib.PDFHexString.fromText(script)
      }));
    } catch (e) { /* ignore */ }
  }

  function formatPageText(tpl, pageNo, total, extra) {
    return String(tpl || '')
      .replace(/\{page\}/g, pageNo).replace(/\{total\}/g, total)
      .replace(/\{n\}/g, String(pageNo).padStart((extra && extra.pad) || 1, '0'))
      .replace(/\{date\}/g, new Date().toLocaleDateString('zh-TW'));
  }
  function drawWatermark(page, font, PDFLib, wm, pageNo, total) {
    var size = page.getSize();
    var text = formatPageText(wm.text, pageNo, total);
    var fs = wm.size || 48;
    var tw = font.widthOfTextAtSize(text, fs);
    var op = wm.opacity == null ? 0.18 : wm.opacity;
    var color = hexToRgb(PDFLib, wm.color || '#888888');
    var draw = function (cx, cy) {
      page.drawText(text, { x: cx - tw / 2, y: cy, size: fs, font: font, color: color, opacity: op,
        rotate: PDFLib.degrees(wm.rotation == null ? 45 : wm.rotation) });
    };
    if (wm.tile) {
      for (var yy = 80; yy < size.height; yy += 220) for (var xx = 120; xx < size.width; xx += 320) draw(xx, yy);
    } else draw(size.width / 2, size.height / 2);
  }
  function drawHeaderFooter(page, font, PDFLib, hf, pageNo, total) {
    var size = page.getSize();
    var fs = hf.size || 11;
    var color = hexToRgb(PDFLib, hf.color || '#555555');
    var put = function (tpl, y, align) {
      if (!tpl) return;
      var text = formatPageText(tpl, pageNo, total, hf);
      var tw = font.widthOfTextAtSize(text, fs);
      var x = align === 'left' ? 36 : align === 'right' ? size.width - 36 - tw : (size.width - tw) / 2;
      page.drawText(text, { x: x, y: y, size: fs, font: font, color: color });
    };
    put(hf.headerLeft, size.height - 30, 'left');
    put(hf.headerCenter, size.height - 30, 'center');
    put(hf.headerRight, size.height - 30, 'right');
    put(hf.footerLeft, 24, 'left');
    put(hf.footerCenter, 24, 'center');
    put(hf.footerRight, 24, 'right');
    if (hf.batesPrefix) {
      var bt = hf.batesPrefix + String((hf.batesStart || 1) + pageNo - 1).padStart(hf.pad || 6, '0');
      var btw = font.widthOfTextAtSize(bt, fs);
      page.drawText(bt, { x: size.width - 36 - btw, y: 40, size: fs, font: font, color: color });
    }
  }

  /* 寫入書籤大綱。items: [{title,page(outIndex),depth}] */
  function writeOutline(doc, PDFLib, items) {
    if (!items || !items.length) return;
    var context = doc.context;
    var nodes = items.map(function (it) {
      return { title: it.title, page: Math.max(0, Math.min(doc.getPageCount() - 1, it.page || 0)), depth: it.depth || 0, zoom: it.zoom || null, y: (typeof it.y === 'number' && isFinite(it.y)) ? it.y : null, actionUrl: it.actionUrl || null, children: [], parent: null };
    });
    var roots = [], stack = [];
    nodes.forEach(function (node) {
      while (stack.length && stack[stack.length - 1].depth >= node.depth) stack.pop();
      if (stack.length) { node.parent = stack[stack.length - 1]; node.parent.children.push(node); }
      else roots.push(node);
      stack.push(node);
    });
    var countDesc = function (node) {
      return node.children.reduce(function (s, c) { return s + 1 + countDesc(c); }, 0);
    };
    var outlineRef = context.nextRef();
    var makeRef = function (node) {
      node.ref = context.nextRef();
      node.children.forEach(makeRef);
    };
    roots.forEach(makeRef);
    var assign = function (siblings, parentRef) {
      siblings.forEach(function (node, i) {
        var dict = context.obj({});
        dict.set(PDFLib.PDFName.of('Title'), PDFLib.PDFHexString.fromText(node.title));
        dict.set(PDFLib.PDFName.of('Parent'), parentRef);
        if (node.actionUrl) {
          dict.set(PDFLib.PDFName.of('A'), context.obj({ Type: 'Action', S: 'URI', URI: PDFLib.PDFString.of(node.actionUrl) }));
        } else {
          dict.set(PDFLib.PDFName.of('Dest'), context.obj([doc.getPage(node.page).ref, PDFLib.PDFName.of('XYZ'), null, node.y != null ? PDFLib.PDFNumber.of(node.y) : null, node.zoom ? PDFLib.PDFNumber.of(node.zoom) : null]));
        }
        if (i > 0) dict.set(PDFLib.PDFName.of('Prev'), siblings[i - 1].ref);
        if (i < siblings.length - 1) dict.set(PDFLib.PDFName.of('Next'), siblings[i + 1].ref);
        if (node.children.length) {
          dict.set(PDFLib.PDFName.of('First'), node.children[0].ref);
          dict.set(PDFLib.PDFName.of('Last'), node.children[node.children.length - 1].ref);
          dict.set(PDFLib.PDFName.of('Count'), PDFLib.PDFNumber.of(countDesc(node)));
        }
        context.assign(node.ref, dict);
        assign(node.children, node.ref);
      });
    };
    assign(roots, outlineRef);
    var outlineDict = context.obj({});
    outlineDict.set(PDFLib.PDFName.of('Type'), PDFLib.PDFName.of('Outlines'));
    outlineDict.set(PDFLib.PDFName.of('First'), roots[0].ref);
    outlineDict.set(PDFLib.PDFName.of('Last'), roots[roots.length - 1].ref);
    outlineDict.set(PDFLib.PDFName.of('Count'), PDFLib.PDFNumber.of(nodes.length));
    context.assign(outlineRef, outlineDict);
    doc.catalog.set(PDFLib.PDFName.of('Outlines'), outlineRef);
    doc.catalog.set(PDFLib.PDFName.of('PageMode'), PDFLib.PDFName.of('UseOutlines'));
  }

  /* 組裝輸出 PDF。opts 見 README；v2 新增：
     watermark, headerFooter, flattenForms, bookmarks, attachments:[{name,bytes}],
     sanitize, optimize, encrypt:{userPassword,ownerPassword,permissions},
     pages[i]: crop, imageDataUrl, ocrWords, background, transition */
  /* #151 表單 XObject 內文字殘留偵測：頁首/頁尾等文字常藏在 Form
     XObject 裡，頁面內容串流改寫刪不到（且 form 多頁共享、不能直接
     改寫，否則其他頁跟著消失）。偵測到墨跡與譯文框重疊就記為殘留，
     呼叫端保留遮蓋，存檔重開（與其他閱讀器）只見譯文。 */
  function streamLatin1(out, stream, PDFLib) {
    if (!stream || !PDFLib.decodePDFRawStream) return null;
    var decoded;
    try { decoded = PDFLib.decodePDFRawStream(stream).decode(); }
    catch (e) { return null; }
    var text = '';
    for (var i = 0; i < decoded.length; i += 8192)
      text += String.fromCharCode.apply(null, decoded.subarray(i, i + 8192));
    return text;
  }
  function matMul(m, n) { // m ∘ n（先 n 後 m），PDF 矩陣 [a b c d e f]
    return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  }
  function transformRect(rect, m) {
    var pts = [[rect.x, rect.y], [rect.x + rect.w, rect.y],
      [rect.x, rect.y + rect.h], [rect.x + rect.w, rect.y + rect.h]]
      .map(function (p) {
        return [m[0] * p[0] + m[2] * p[1] + m[4],
                m[1] * p[0] + m[3] * p[1] + m[5]];
      });
    var xs = pts.map(function (p) { return p[0]; });
    var ys = pts.map(function (p) { return p[1]; });
    return { x: Math.min.apply(null, xs), y: Math.min.apply(null, ys),
      w: Math.max.apply(null, xs) - Math.min.apply(null, xs),
      h: Math.max.apply(null, ys) - Math.min.apply(null, ys) };
  }
  /* xobjectDicts：由內而外的 XObject 字典鏈（form 自身 Resources
     優先，查不到退回外層 form／頁面 Resources——巢狀 form 常不帶
     Resources，名稱要靠頁面字典解析，審查 B2）。
     Fail-closed（審查 B2）：查不到物件、Subtype 無法確認為
     Image/Form、解碼失敗、巢狀過深或循環引用時，一律記殘留，
     呼叫端保留遮蓋並警告；只有確認是 Image 或已完整解析 form
     且墨跡不重疊時才不記。寧可多畫遮蓋，不可誤判全刪成功。 */
  function markFormTextRemaining(out, placements, xobjectDicts, eraseRects,
      eraseRectAnn, remainingPerAnn, PDFLib, depth, seen) {
    if (!placements || !placements.length) return;
    var markAll = function () {
      var done = {};
      eraseRectAnn.forEach(function (ai) {
        if (!done[ai]) { done[ai] = true; remainingPerAnn[ai]++; }
      });
    };
    if (depth > 5) { markAll(); return; }
    placements.forEach(function (pl) {
      try {
      var ref = null;
      (xobjectDicts || []).forEach(function (dict) {
        if (ref || !dict || !dict.get) return;
        try { ref = dict.get(PDFLib.PDFName.of(pl.name)); } catch (e) { /* */ }
      });
      if (!ref) { markAll(); return; }
      var stream = out.context.lookup(ref);
      if (!stream || !stream.dict) { markAll(); return; }
      /* Subtype 可能是間接物件，須 lookup 後再判（審查 B2） */
      var subtypeObj = stream.dict.get(PDFLib.PDFName.of('Subtype'));
      var subtype = subtypeObj ? out.context.lookup(subtypeObj) : null;
      var subtypeStr = subtype ? subtype.toString() : '';
      if (subtypeStr === '/Image') return; // 確認是圖片，無文字
      if (subtypeStr !== '/Form') { markAll(); return; }
      var key = String(ref);
      if (seen[key]) { markAll(); return; } // 循環引用：深層文字查不完
      var text = streamLatin1(out, stream, PDFLib);
      if (text == null || !ContentRewrite.parseOps) { markAll(); return; }
      var matrix = [1, 0, 0, 1, 0, 0];
      var mObj = stream.dict.get(PDFLib.PDFName.of('Matrix'));
      if (mObj) {
        var mArr = out.context.lookup(mObj);
        if (!mArr || !mArr.asArray || mArr.asArray().length < 6) {
          markAll(); return; // Matrix 查不到：墨跡位置不可信
        }
        var badMatrix = false;
        matrix = mArr.asArray().slice(0, 6).map(function (n) {
          var v = out.context.lookup(n);
          if (!v || !v.asNumber) { badMatrix = true; return 0; }
          return v.asNumber();
        });
        if (badMatrix) { markAll(); return; }
      }
      var toPage = matMul(pl.ctm || [1, 0, 0, 1, 0, 0], matrix);
      var ops = ContentRewrite.parseOps(text);
      var nested = [];
      ops.forEach(function (op) {
        if (op.name === 'Do') {
          var nameTok = op.operands.filter(function (o) {
            return o.type === 'name'; })[0];
          if (nameTok) nested.push({ name: nameTok.value,
            ctm: matMul(toPage, op.ctm) });
          return;
        }
        if (!op.hasInk || !op.textBbox) return;
        var bbox = transformRect(op.textBbox, toPage);
        eraseRects.forEach(function (r, ri) {
          var iw = Math.min(bbox.x + bbox.w, r.x + r.w) - Math.max(bbox.x, r.x);
          var ih = Math.min(bbox.y + bbox.h, r.y + r.h) - Math.max(bbox.y, r.y);
          if (iw > 2 && ih > bbox.h * 0.3)
            remainingPerAnn[eraseRectAnn[ri]]++;
        });
      });
      if (nested.length) {
        var nestedXo = null;
        try {
          var resObj = stream.dict.get(PDFLib.PDFName.of('Resources'));
          var res = resObj ? out.context.lookup(resObj) : null;
          nestedXo = res && res.lookup
            ? res.lookup(PDFLib.PDFName.of('XObject')) : null;
        } catch (e) { nestedXo = null; }
        var seen2 = Object.assign({}, seen); seen2[key] = true;
        /* 自身 Resources 查不到時退回外層字典鏈（審查 B2） */
        markFormTextRemaining(out, nested,
          [nestedXo].concat(xobjectDicts || []), eraseRects,
          eraseRectAnn, remainingPerAnn, PDFLib, depth + 1, seen2);
      }
      } catch (e) { markAll(); }
    });
  }

  /* v5 真改寫：移除編輯區塊的舊文字運算子、底層替換既有圖片 XObject。
     回傳 { erasedAnns:Set(ann), replacedAnns:Set(ann) }；失敗時保留遮蓋並警告。
     #151：erasedAnns 只收「有刪到且無殘留」的區塊；刪一半或表單物件
     內還有字時不算成功，繪製端會畫遮蓋，避免存檔重開中英疊字。 */
  async function trueRewritePage(out, page, pg, PDFLib, onWarning) {
    var result = { erasedAnns: new Set(), replacedAnns: new Set() };
    if (!ContentRewrite || pg.blank || pg.imageDataUrl) return result;
    var anns = pg.anns || [];
    var eraseAnns = anns.filter(function (a) {
      return (a.type === 'textblock' && a.cover !== false) || a.type === 'cover';
    });
    var imageAnns = anns.filter(function (a) { return a.type === 'imageedit' && a.orig && a.dataUrl; });
    var vectorEdits = pg.vectorEdits || [];
    if (!eraseAnns.length && !imageAnns.length && !vectorEdits.length) return result;
    /* Contents 可能是 ref、ref 陣列，或直接串流物件（#151：直接
       物件時 assign(ref) 寫不回去、改寫 silently 失效卻回報已刪）。
       取原始 entry 區分，寫回時直接物件改註冊新 ref 並更新頁面。 */
    var contentsRaw = page.node.get(PDFLib.PDFName.of('Contents'));
    if (!contentsRaw) return result;
    var contents = out.context.lookup(contentsRaw);
    var refs = [];
    if (contents && contents.asArray)
      contents.asArray().forEach(function (r) { refs.push(r); });
    else refs.push(contentsRaw);
    // 每個編輯區塊同時擦原文處（eraseRect）與目前位置，避免拖移後原文殘留（#53）
    var eraseRects = [], eraseRectAnn = [];
    eraseAnns.forEach(function (a, ai) {
      if (a.eraseRect) { eraseRects.push(a.eraseRect); eraseRectAnn.push(ai); }
      eraseRects.push({ x: a.x, y: a.y, w: a.w, h: a.h }); eraseRectAnn.push(ai);
    });
    var adjusts = imageAnns.map(function (a) {
      return { ann: a, orig: a.orig, rect: { x: a.x, y: a.y, w: a.w, h: a.h }, rotation: a.rotation || 0 };
    });
    var erasedPerRect = eraseAnns.map(function () { return 0; });
    var remainingPerAnn = eraseAnns.map(function () { return 0; });
    var placements = [];
    var vectorOffset = 0, vectorApplied = 0;
    for (var ri = 0; ri < refs.length; ri++) {
      var stream = null;
      try { stream = out.context.lookup(refs[ri]); } catch (e) { stream = null; }
      var decoded = null;
      if (stream && PDFLib.decodePDFRawStream) {
        try { decoded = PDFLib.decodePDFRawStream(stream).decode(); }
        catch (e) { decoded = null; }
      }
      if (!decoded) {
        /* 內容串流解不開：無法確認舊文字已刪光，記殘留保留
           遮蓋警告（fail-closed，審查 B2），不可當作沒事。 */
        eraseAnns.forEach(function (a, ai) { remainingPerAnn[ai]++; });
        continue;
      }
      var text = '';
      for (var bi = 0; bi < decoded.length; bi += 8192) {
        text += String.fromCharCode.apply(null, decoded.subarray(bi, bi + 8192));
      }
      var rw = ContentRewrite.rewriteContent(text, { eraseRects: eraseRects, imageAdjusts: adjusts });
      rw.erasedPerRect.forEach(function (n, i) { erasedPerRect[eraseRectAnn[i]] += n; });
      (rw.remainingPerRect || []).forEach(function (n, i) {
        remainingPerAnn[eraseRectAnn[i]] += n;
      });
      (rw.imagePlacements || []).forEach(function (pl) { placements.push(pl); });
      var newText = rw.content;
      /* v8：原有向量形狀底層改寫（刪除/改色/線寬/移動/改點）。
         索引為整頁跨內容串流的解析順序；逐串流以 offset 對應。 */
      if (vectorEdits.length && V8Core) {
        var shapeCount = V8Core.parseVectorPaths(newText).length;
        var localEdits = vectorEdits
          .filter(function (e) { return e.index >= vectorOffset && e.index < vectorOffset + shapeCount; })
          .map(function (e) { return Object.assign({}, e, { index: e.index - vectorOffset }); });
        if (localEdits.length) {
          var vr = V8Core.rewriteVectorShapes(newText, localEdits);
          newText = vr.content;
          vectorApplied += vr.applied;
        }
        vectorOffset += shapeCount;
      }
      if (newText !== text) {
        if (refs[ri] && typeof refs[ri].objectNumber === 'number') {
          out.context.assign(refs[ri], out.context.flateStream(newText));
        } else {
          var newRef = out.context.register(out.context.flateStream(newText));
          if (contents && contents.asArray && contents.set) contents.set(ri, newRef);
          else page.node.set(PDFLib.PDFName.of('Contents'), newRef);
        }
      }
    }
    if (vectorEdits.length && vectorApplied < vectorEdits.length && onWarning) {
      onWarning('有 ' + (vectorEdits.length - vectorApplied) +
        ' 個向量形狀編輯無法套用到內容串流（可能在表單物件內），已略過。');
    }
    result.vectorApplied = vectorApplied;
    var xobjects = null;
    try {
      var resources = page.node.Resources();
      xobjects = resources && resources.lookup(PDFLib.PDFName.of('XObject'));
    } catch (e) { xobjects = null; }
    if (eraseAnns.length)
      markFormTextRemaining(out, placements, [xobjects], eraseRects,
        eraseRectAnn, remainingPerAnn, PDFLib, 0, {});
    eraseAnns.forEach(function (a, i) {
      if (erasedPerRect[i] > 0 && remainingPerAnn[i] === 0)
        result.erasedAnns.add(a);
      else if (onWarning) onWarning(erasedPerRect[i] > 0
        ? '有一處編輯區塊的舊文字只移除一部分（其餘可能在表單物件內或與鄰欄同行），已保留遮蓋避免新舊疊字；機密內容請用遮蔽。'
        : '有一處編輯區塊的舊文字無法自底層移除（可能是表單物件內文字），已保留遮蓋；機密內容請用遮蔽。');
    });
    for (var ai = 0; ai < adjusts.length; ai++) {
      var adj = adjusts[ai];
      if (!adj._matchedName || !xobjects) continue;
      try {
        var oldRef = xobjects.get(PDFLib.PDFName.of(adj._matchedName));
        if (!oldRef) continue;
        var bytes = dataUrlToBytes(adj.ann.dataUrl);
        var embedded = /image\/png/.test(adj.ann.dataUrl)
          ? await out.embedPng(bytes) : await out.embedJpg(bytes);
        if (embedded.embedder && embedded.embedder.embedIntoContext) {
          await embedded.embedder.embedIntoContext(out.context, embedded.ref);
        }
        var newStream = out.context.lookup(embedded.ref);
        // 複製新圖串流指派到舊 ref：舊圖資料真正被取代
        // （同一串流物件掛兩個 ref 會讓 writer 失敗，必須複製）
        var rawBytes = PDFLib.decodePDFRawStream(newStream).decode();
        var filterName = '';
        var filterObj = newStream.dict.get(PDFLib.PDFName.of('Filter'));
        if (filterObj) filterName = filterObj.toString();
        var clone = filterName.indexOf('DCTDecode') >= 0
          ? out.context.stream(rawBytes)
          : out.context.flateStream(rawBytes);
        newStream.dict.entries().forEach(function (entry) {
          var key = entry[0].toString().replace(/^\//, '');
          if (['Length', 'Filter', 'DecodeParms'].indexOf(key) < 0) {
            clone.dict.set(entry[0], entry[1]);
          }
        });
        if (filterName.indexOf('DCTDecode') >= 0) {
          clone.dict.set(PDFLib.PDFName.of('Filter'), PDFLib.PDFName.of('DCTDecode'));
        }
        out.context.assign(oldRef, clone);
        result.replacedAnns.add(adj.ann);
      } catch (e) {
        if (onWarning) onWarning('既有圖片底層替換失敗，已改用遮蓋方式：' + e.message);
      }
    }
    return result;
  }

  async function buildPdf(opts) {
    var PDFLib = opts.PDFLib;
    ctxLib = PDFLib;
    var out = await PDFLib.PDFDocument.create({ updateMetadata: false });
    out.registerFontkit(opts.fontkit);
    var font = await out.embedFont(opts.fontBytes, { subset: opts.embedSubset !== false });
    var srcDocs = [];
    for (var s = 0; s < opts.sources.length; s++) {
      srcDocs.push(opts.sources[s] ? await PDFLib.PDFDocument.load(opts.sources[s], { ignoreEncryption: true }) : null);
    }
    var indices = opts.onlyIndices || opts.pages.map(function (_, i) { return i; });
    if (!indices.length) throw new Error('沒有可輸出的頁面（頁數為 0），已取消存檔以免產生空白文件。');
    srcDocs.forEach(function (sd) {
      if (sd && sd.isEncrypted) throw new Error('來源 PDF 已加密，無法直接匯出（內容會遺失）。請先以密碼開啟文件，程式會先解密再編輯。');
    });
    var total = indices.length;
    var fieldDefs = [];
    var skippedAnns = 0;
    var linkAnns = [];
    var outIndexOf = {};
    indices.forEach(function (idx, k) { outIndexOf[idx] = k; });

    /* 批次複製頁面（v6 修匯出肥大）：同一來源只呼叫一次 copyPages，
       共享字型/圖片只複製一份。逐頁呼叫會讓 pdf-lib 每次新建
       PDFObjectCopier、去重表歸零，共享資源被複製 total 份
       （233 頁手冊 20MB -> 394MB）。例外維持逐頁個別複製：
       imageedit 底層替換（改寫 XObject ref 會連帶共享頁）、
       同一 srcIndex 重複出現（複製頁，避免共用內容串流互相污染）。 */
    var preCopied = {};
    var batchBySrc = {};
    indices.forEach(function (idx, k) {
      var pg0 = opts.pages[idx];
      if (pg0.blank || pg0.imageDataUrl) return;
      var hasImageEdit = (pg0.anns || []).some(function (a) {
        return a.type === 'imageedit' && a.orig && a.dataUrl;
      });
      if (hasImageEdit) return;
      if ((pg0.vectorEdits || []).length) return; // 向量改寫改內容串流，不可共享
      (batchBySrc[pg0.src] = batchBySrc[pg0.src] || []).push(k);
    });
    for (var srcKey in batchBySrc) {
      var seenSrcIndex = {}, batchKs = [], batchSrcIndices = [];
      batchBySrc[srcKey].forEach(function (k2) {
        var si = opts.pages[indices[k2]].srcIndex;
        if (seenSrcIndex[si]) return;
        seenSrcIndex[si] = true;
        batchKs.push(k2); batchSrcIndices.push(si);
      });
      if (!batchSrcIndices.length) continue;
      var batchPages = await out.copyPages(srcDocs[srcKey], batchSrcIndices);
      batchKs.forEach(function (k2, i2) { preCopied[k2] = batchPages[i2]; });
    }

    for (var k = 0; k < total; k++) {
      var pg = opts.pages[indices[k]];
      var page;
      if (pg.imageDataUrl) {
        // 遮蔽/光柵化後的圖片頁：原內容完全移除
        var ib = dataUrlToBytes(pg.imageDataUrl);
        var iimg = /image\/png/.test(pg.imageDataUrl) ? await out.embedPng(ib) : await out.embedJpg(ib);
        page = out.addPage([pg.w || 595, pg.h || 842]);
        page.drawImage(iimg, { x: 0, y: 0, width: pg.w || 595, height: pg.h || 842 });
      } else if (pg.blank) {
        page = out.addPage([pg.w || 595, pg.h || 842]);
      } else {
        if (preCopied[k]) {
          page = preCopied[k];
        } else {
          var copied = await out.copyPages(srcDocs[pg.src], [pg.srcIndex]);
          page = copied[0];
        }
        out.addPage(page);
        var baseRot = page.getRotation().angle || 0;
        if (pg.rot) page.setRotation(PDFLib.degrees(((baseRot + pg.rot) % 360 + 360) % 360));
        if (pg.pageScale && pg.pageScale !== 1 && page.scale) {
          var psz = page.getSize();
          try { page.scale(psz.width * pg.pageScale, psz.height * pg.pageScale); } catch (e) { /* ignore */ }
        }
        if (opts.flattenForms !== false && opts.sourceFields && opts.sourceFields[pg.src]) {
          drawFormValues(page, font, PDFLib, opts.sourceFields[pg.src],
            (opts.formValues || {})[pg.src] || {}, pg.srcIndex);
        }
      }
      var rewrite = await trueRewritePage(out, page, pg, PDFLib, opts.onWarning);
      if (pg.background) {
        var ps = page.getSize();
        page.drawRectangle({ x: 0, y: 0, width: ps.width, height: ps.height, color: hexToRgb(PDFLib, pg.background), opacity: pg.backgroundOpacity == null ? 0.25 : pg.backgroundOpacity });
      }
      var anns = pg.anns || [];
      for (var a = 0; a < anns.length; a++) {
        var ann = anns[a];
        if (ann.type === 'formfield') {
          if (opts.flattenForms) {
            var fv = (opts.newFieldValues || {})[ann.name];
            if (ann.fieldType === 'checkbox') {
              page.drawRectangle({ x: ann.x, y: ann.y, width: ann.w, height: ann.h, borderColor: PDFLib.rgb(0.3, 0.3, 0.3), borderWidth: 1, opacity: 0, borderOpacity: 1 });
              if (fv) drawTextBlock(page, font, PDFLib, '✓', ann.x + 2, ann.y + ann.h, Math.min(16, ann.h), '#0000aa', 0);
            } else if (fv) {
              drawTextBlock(page, font, PDFLib, String(fv), ann.x + 3, ann.y + ann.h - 2, ann.fontSize || 12, '#0000aa', ann.w - 6);
            }
          } else {
            if (ann.fieldType === 'image' && ann.dataUrl) {
              try {
                var ib2 = dataUrlToBytes(ann.dataUrl);
                var iimg2 = /image\/png/.test(ann.dataUrl)
                  ? await out.embedPng(ib2) : await out.embedJpg(ib2);
                page.drawImage(iimg2, { x: ann.x, y: ann.y, width: ann.w, height: ann.h });
              } catch (e) { if (opts.onWarning) opts.onWarning('圖片欄位圖片無法寫入：' + e.message); }
            }
            fieldDefs.push(Object.assign({}, ann, { page: k }));
          }
          continue;
        }
        if (ann.type === 'link') { linkAnns.push({ ann: ann, page: page }); continue; }
        if (rewrite.replacedAnns.has(ann)) continue;
        try { await drawAnnotation(out, page, ann, { PDFLib: PDFLib, font: font, erased: rewrite.erasedAnns.has(ann) }); }
        catch (e) { skippedAnns++; if (opts.onWarning) opts.onWarning('有註解無法寫入已略過：' + e.message); }
      }
      // OCR 隱形文字層
      (pg.ocrWords || []).forEach(function (w) {
        if (!w.text) return;
        try {
          page.drawText(w.text, { x: w.x, y: w.y, size: Math.max(4, w.h || 10), font: font, color: PDFLib.rgb(0, 0, 0), opacity: 0 });
        } catch (e) { /* 字元不在字型內時略過 */ }
      });
      if (opts.watermark && inRange(opts.watermark.range, k + 1)) drawWatermark(page, font, PDFLib, opts.watermark, k + 1, total);
      if (opts.headerFooter && inRange(opts.headerFooter.range, k + 1)) drawHeaderFooter(page, font, PDFLib, opts.headerFooter, k + 1, total);
      if (pg.targetSize && pg.targetSize.w > 0 && pg.targetSize.h > 0) {
        // 正規化：內容等比縮放至目標尺寸並置中，頁面框改為目標尺寸
        try {
          var cur = page.getSize();
          var fit = Math.min(pg.targetSize.w / cur.width, pg.targetSize.h / cur.height);
          if (Math.abs(fit - 1) > 0.001 && page.scaleContent) page.scaleContent(fit, fit);
          if (page.translateContent) {
            page.translateContent((pg.targetSize.w - cur.width * fit) / 2,
            (pg.targetSize.h - cur.height * fit) / 2);
          }
          page.setSize(pg.targetSize.w, pg.targetSize.h);
        } catch (e) { if (opts.onWarning) opts.onWarning('頁面正規化失敗：' + e.message); }
      }
      if (pg.crop) {
        try { page.setCropBox(pg.crop.x, pg.crop.y, pg.crop.w, pg.crop.h); } catch (e) { /* ignore */ }
      } else if (pg.margins) {
        try {
          var ms = page.getSize(), mg = pg.margins;
          page.setCropBox(mg.left || 0, mg.bottom || 0,
            Math.max(10, ms.width - (mg.left || 0) - (mg.right || 0)),
            Math.max(10, ms.height - (mg.top || 0) - (mg.bottom || 0)));
        } catch (e) { /* ignore */ }
      }
      if (pg.transition) {
        try {
          page.node.set(PDFLib.PDFName.of('Trans'), out.context.obj({
            Type: 'Trans', S: pg.transition, D: 1
          }));
          page.node.set(PDFLib.PDFName.of('Dur'), PDFLib.PDFNumber.of(5));
        } catch (e) { /* ignore */ }
      }
    }

    // 連結（需等所有頁建立後才能指向內部頁）
    linkAnns.forEach(function (la) {
      var target = null;
      if (la.ann.targetPage != null && outIndexOf[la.ann.targetPage] != null) {
        target = out.getPage(outIndexOf[la.ann.targetPage]);
      }
      try { addLinkAnnotation(out, la.page, la.ann, target); } catch (e) { /* ignore */ }
    });

    // 真表單欄位：新欄位 + 原有欄位重建（非壓平模式）
    if (opts.flattenForms === false) {
      var allValues = Object.assign({}, opts.newFieldValues || {});
      if (opts.recreateSourceFields !== false && opts.sourceFields) {
        opts.sourceFields.forEach(function (fields, srcIdx) {
          (fields || []).forEach(function (f) {
            (f.widgets || []).forEach(function (w) {
              var outIdx = null;
              indices.forEach(function (idx, kk) {
                var p2 = opts.pages[idx];
                if (!p2.blank && p2.src === srcIdx && p2.srcIndex === w.pageIndex) outIdx = kk;
              });
              if (outIdx == null) return;
              fieldDefs.push({ name: f.name, fieldType: f.type === 'textfield' ? 'text' : f.type,
                x: w.x, y: w.y, w: w.w, h: w.h, page: outIdx, options: f.options,
                defaultValue: (opts.formValues && opts.formValues[srcIdx] || {})[f.name] });
            });
          });
        });
      }
      if (fieldDefs.length) createFormFields(out, PDFLib, font, fieldDefs, allValues);
    }

    if (opts.bookmarks && opts.bookmarks.length) {
      var bm = opts.bookmarks
        .filter(function (b) { return outIndexOf[b.page] != null; })
        .map(function (b) { return { title: b.title, page: outIndexOf[b.page], depth: b.depth || 0, zoom: b.zoom || null, y: (typeof b.y === 'number') ? b.y : null, actionUrl: b.actionUrl || null }; });
      try { writeOutline(out, PDFLib, bm); } catch (e) { /* ignore */ }
    }
    (opts.attachments || []).forEach(function (at) {
      // attach 為 async，於下方統一 await
      void at;
    });
    if (opts.attachments && out.attach) {
      for (var ai = 0; ai < opts.attachments.length; ai++) {
        try { await out.attach(opts.attachments[ai].bytes, opts.attachments[ai].name, { description: opts.attachments[ai].description || '' }); } catch (e) { /* ignore */ }
      }
    }
    if (opts.sanitize) {
      out.setTitle(''); out.setAuthor(''); out.setSubject(''); out.setKeywords([]);
      try { out.catalog.delete(PDFLib.PDFName.of('Names')); } catch (e) { /* ignore */ }
      try { out.catalog.delete(PDFLib.PDFName.of('OpenAction')); } catch (e) { /* ignore */ }
      try { out.catalog.delete(PDFLib.PDFName.of('AA')); } catch (e) { /* ignore */ }
    } else if (opts.metadata) {
      if (opts.metadata.title) out.setTitle(opts.metadata.title);
      if (opts.metadata.author) out.setAuthor(opts.metadata.author);
      if (opts.metadata.subject) out.setSubject(opts.metadata.subject);
      if (opts.metadata.keywords) out.setKeywords(String(opts.metadata.keywords).split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean));
    }
    if (opts.docLanguage && !opts.sanitize) {
      try { out.catalog.set(PDFLib.PDFName.of('Lang'), PDFLib.PDFString.of(opts.docLanguage)); } catch (e) {}
    }
    if (opts.icc && opts.icc.bytes && V9Core) {
      try { V9Core.embedOutputIntent(out, PDFLib, opts.icc.bytes, opts.icc); }
      catch (e) { if (opts.onWarning) opts.onWarning('ICC 嵌入失敗：' + e.message); }
    }
    if (opts.tags && opts.tags.pagesBlocks && V9Core) {
      try { V9Core.writeBasicTags(out, PDFLib, opts.tags.pagesBlocks, opts.tags.lang); }
      catch (e) { if (opts.onWarning) opts.onWarning('標籤樹寫入失敗：' + e.message); }
    }
    out.setProducer('PWD-Editor');
    out.setCreator(opts.organization ? ('PWD-Editor（' + opts.organization + '）') : 'PWD-Editor');
    if (opts.encrypt && out.encrypt) {
      out.encrypt({
        userPassword: opts.encrypt.userPassword || undefined,
        ownerPassword: opts.encrypt.ownerPassword || undefined,
        permissions: opts.encrypt.permissions
      });
    }
    return out.save({ useObjectStreams: !!opts.optimize });
  }
  function inRange(range, pageNo) {
    if (!range) return true;
    return pageNo >= (range[0] || 1) && pageNo <= (range[1] || 1e9);
  }

  /* 批次處理單檔：浮水印/頁碼/旋轉（pdf-lib 直接操作） */
  async function batchTransform(opts) {
    var PDFLib = opts.PDFLib;
    var doc = await PDFLib.PDFDocument.load(opts.bytes, { ignoreEncryption: true });
    if (doc.isEncrypted) throw new Error('此 PDF 已加密，批次處理無法套用。請先解密或以密碼開啟後另存。');
    if (!doc.getPageCount()) throw new Error('此 PDF 沒有頁面，無法處理。');
    doc.registerFontkit(opts.fontkit);
    var font = await doc.embedFont(opts.fontBytes, { subset: true });
    var pages = doc.getPages();
    var expand = function (tpl, i) {
      return V8Core ? V8Core.expandMacroVars(tpl, {
        fileName: opts.fileName, author: opts.author, title: opts.title,
        page: i + 1, total: pages.length }) : tpl;
    };
    pages.forEach(function (page, i) {
      if (opts.rotate) page.setRotation(PDFLib.degrees(((page.getRotation().angle + opts.rotate) % 360 + 360) % 360));
      if (opts.watermark) drawWatermark(page, font, PDFLib,
        Object.assign({}, opts.watermark, { text: expand(opts.watermark.text, i) }), i + 1, pages.length);
      if (opts.headerFooter) {
        var hf = Object.assign({}, opts.headerFooter);
        ['headerLeft', 'headerCenter', 'headerRight', 'footerLeft', 'footerCenter', 'footerRight']
          .forEach(function (kk) { if (hf[kk]) hf[kk] = expand(hf[kk], i); });
        drawHeaderFooter(page, font, PDFLib, hf, i + 1, pages.length);
      }
    });
    if (opts.metadata) {
      if (opts.metadata.title) doc.setTitle(expand(opts.metadata.title, 0));
      if (opts.metadata.author) doc.setAuthor(expand(opts.metadata.author, 0));
      if (opts.metadata.subject) doc.setSubject(expand(opts.metadata.subject, 0));
      if (opts.metadata.keywords) doc.setKeywords([expand(opts.metadata.keywords, 0)]);
    }
    return doc.save({ useObjectStreams: !!opts.optimize });
  }

  /* N-up / 小冊子 / 海報拼版：把來源頁面縮放排到新頁 */
  async function imposePdf(opts) {
    var PDFLib = opts.PDFLib;
    var src = await PDFLib.PDFDocument.load(opts.bytes, { ignoreEncryption: true });
    if (!src.getPageCount()) throw new Error('此 PDF 沒有頁面，無法拼版。');
    if ((opts.cols != null && opts.cols < 1) || (opts.rows != null && opts.rows < 1)) {
      throw new Error('拼版欄列數必須至少為 1。');
    }
    var out = await PDFLib.PDFDocument.create();
    var embedded = await out.embedPdf(src);
    var cols = opts.cols || 2, rows = opts.rows || 1;
    var sheetW = opts.sheetW || 842, sheetH = opts.sheetH || 595; // A4 橫式預設
    var order = opts.order || embedded.map(function (_, i) { return i; });
    var per = cols * rows;
    for (var s = 0; s < order.length; s += per) {
      var page = out.addPage([sheetW, sheetH]);
      for (var k = 0; k < per && s + k < order.length; k++) {
        var idx = order[s + k];
        if (idx == null || idx < 0 || idx >= embedded.length) continue;
        var ep = embedded[idx];
        var cellW = sheetW / cols, cellH = sheetH / rows;
        var scale = opts.zoom ? opts.zoom : Math.min(cellW / ep.width, cellH / ep.height) * 0.96;
        var col = k % cols, row = Math.floor(k / cols);
        page.drawPage(ep, {
          x: col * cellW + (cellW - ep.width * scale) / 2,
          y: sheetH - (row + 1) * cellH + (cellH - ep.height * scale) / 2,
          xScale: scale, yScale: scale
        });
      }
    }
    return out.save();
  }
  function bookletOrder(n) {
    var total = Math.ceil(n / 4) * 4, order = [];
    for (var i = 0; i < total / 2; i += 2) {
      order.push(total - 1 - i, i, i + 1, total - 2 - i);
    }
    return order.map(function (x) { return x < n ? x : -1; });
  }

  var api = {
    buildPdf: buildPdf, getFormFields: getFormFields, hexToRgb: hexToRgb, wrapLines: wrapLines,
    batchTransform: batchTransform, imposePdf: imposePdf, bookletOrder: bookletOrder,
    createFormFields: createFormFields, formatPageText: formatPageText
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ExportCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
