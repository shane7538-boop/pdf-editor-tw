/* 繁中 PDF 編輯器 - CAD（DXF/DWG）雙向轉換核心（瀏覽器與 Node 共用）
   通用圖元模型 entities:
     {type:'line', layer, color:[r,g,b]|null, x1,y1,x2,y2}
     {type:'polyline', layer, color, points:[[x,y]..], closed, bulges:[..]}
     {type:'circle'|'arc', layer, color, cx,cy,r, start,end(弧度,arc)}
     {type:'ellipse', layer, color, cx,cy,rx,ry,rot,start,end}
     {type:'point', layer, color, x,y}
     {type:'text', layer, color, x,y,height,rotation(弧度),text}
   DWG 讀寫透過開源函式庫 @node-projects/acad-ts（MIT）adapter，
   支援 AC1009-AC1032；不支援的版本/損壞檔由呼叫端誠實提示。 */
(function (global) {
  'use strict';

  /* ---------- ACI 顏色 ---------- */
  var ACI = {
    1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255],
    5: [0, 0, 255], 6: [255, 0, 255], 7: [0, 0, 0], 8: [128, 128, 128],
    9: [192, 192, 192], 10: [255, 0, 0], 30: [255, 127, 0], 40: [255, 191, 0],
    50: [255, 255, 0], 70: [127, 255, 0], 90: [0, 255, 0], 110: [0, 255, 127],
    130: [0, 255, 255], 150: [0, 127, 255], 170: [0, 0, 255], 190: [127, 0, 255],
    210: [255, 0, 255], 230: [255, 0, 127], 250: [51, 51, 51], 251: [80, 80, 80],
    252: [105, 105, 105], 253: [130, 130, 130], 254: [190, 190, 190], 255: [255, 255, 255]
  };
  function aciToRgb(i) {
    if (i == null || i === 0 || i === 256) return null; // ByBlock/ByLayer
    if (ACI[i]) return ACI[i].slice();
    // 其餘 ACI 以色相近似
    var hue = ((i - 10) % 240) / 240 * 360;
    var c = 1, x = c * (1 - Math.abs(((hue / 60) % 2) - 1)), m = 0, r = 0, g = 0, b = 0;
    if (hue < 60) { r = c; g = x; } else if (hue < 120) { r = x; g = c; }
    else if (hue < 180) { g = c; b = x; } else if (hue < 240) { g = x; b = c; }
    else if (hue < 300) { r = x; b = c; } else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }
  function rgbToAci(rgb) {
    if (!rgb) return 7;
    var best = 7, bd = 1e18;
    Object.keys(ACI).forEach(function (k) {
      var a = ACI[k], d = (a[0] - rgb[0]) ** 2 + (a[1] - rgb[1]) ** 2 + (a[2] - rgb[2]) ** 2;
      if (d < bd) { bd = d; best = Number(k); }
    });
    return best;
  }

  /* ---------- DXF ASCII 解析 ---------- */
  function parseDxf(text) {
    var lines = String(text).split(/\r\n|\r|\n/);
    var pairs = [];
    for (var i = 0; i + 1 < lines.length; i += 2) {
      var code = parseInt(lines[i].trim(), 10);
      if (isNaN(code)) { i--; continue; }
      pairs.push([code, lines[i + 1]]);
    }
    var layers = {}; // name -> {color}
    var blocks = {}; // name -> entities（未套用插入變換）
    var entities = [];
    var section = null, cur = null, curBlock = null, inLayerTable = false, layerName = null;
    function flush() {
      if (!cur) return;
      var e = buildEntity(cur, layers);
      if (e) (curBlock ? blocks[curBlock] : entities).push(e);
      cur = null;
    }
    for (var p = 0; p < pairs.length; p++) {
      var code = pairs[p][0], val = pairs[p][1].trim();
      if (code === 0 && val === 'SECTION') { section = null; continue; }
      if (code === 2 && section === null && !cur) { section = val; continue; }
      if (code === 0 && val === 'ENDSEC') { flush(); section = null; curBlock = null; inLayerTable = false; continue; }
      if (section === 'TABLES') {
        if (code === 0 && val === 'LAYER') { inLayerTable = true; layerName = null; continue; }
        if (inLayerTable && code === 2) { layerName = val; layers[val] = layers[val] || {}; }
        if (inLayerTable && code === 62 && layerName) layers[layerName].color = aciToRgb(Math.abs(parseInt(val, 10)));
        if (code === 0 && val !== 'LAYER') inLayerTable = false;
        continue;
      }
      if (section === 'BLOCKS') {
        if (code === 0 && val === 'BLOCK') { flush(); cur = { type: 'BLOCK', g: {} }; continue; }
        if (code === 0 && val === 'ENDBLK') { flush(); curBlock = null; cur = null; continue; }
        if (cur && cur.type === 'BLOCK') {
          if (code === 2) { curBlock = val; blocks[val] = blocks[val] || []; }
          if (code === 10) blocks[curBlock + ':base'] = [parseFloat(val), 0];
          if (code === 20 && blocks[curBlock + ':base']) blocks[curBlock + ':base'][1] = parseFloat(val);
          if (code === 0) { cur = null; }
          else continue;
        }
      }
      if (section !== 'ENTITIES' && section !== 'BLOCKS') continue;
      if (code === 0) {
        // POLYLINE 的 VERTEX/SEQEND 由 buildEntity 處理：先收集
        if (cur && cur.type === 'POLYLINE' && (val === 'VERTEX' || val === 'SEQEND')) {
          cur.sub = cur.sub || []; cur.sub.push({ type: val, g: {} }); continue;
        }
        flush();
        cur = { type: val, g: {}, list: [] };
        continue;
      }
      if (!cur) continue;
      var target = (cur.sub && cur.sub.length) ? cur.sub[cur.sub.length - 1] : cur;
      if (target.g[code] === undefined) target.g[code] = val;
      target.list = target.list || [];
      target.list.push([code, val]);
    }
    flush();
    // 展開 INSERT
    var expanded = [], guard = 0;
    (function expand(list, m) {
      list.forEach(function (e) {
        if (e.type === 'insert') {
          if (++guard > 5000) return;
          var base = blocks[e.name + ':base'] || [0, 0];
          var cos = Math.cos(e.rotation), sin = Math.sin(e.rotation);
          var mm = {
            a: cos * e.sx, b: sin * e.sx, c: -sin * e.sy, d: cos * e.sy,
            e: e.x - (cos * e.sx * base[0] - sin * e.sy * base[1]),
            f: e.y - (sin * e.sx * base[0] + cos * e.sy * base[1])
          };
          expand(blocks[e.name] || [], compose(m, mm));
        } else expanded.push(transformEntity(e, m));
      });
    })(entities, null);
    return { entities: expanded, layers: layers };
  }
  function compose(m, n) {
    if (!m) return n;
    return {
      a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b,
      c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
      e: m.a * n.e + m.c * n.f + m.e, f: m.b * n.e + m.d * n.f + m.f
    };
  }
  function applyM(m, x, y) { return m ? [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f] : [x, y]; }
  function transformEntity(e, m) {
    if (!m) return e;
    var s = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) || 1;
    var rot = Math.atan2(m.b, m.a);
    var o = Object.assign({}, e);
    if (e.type === 'line') { var a = applyM(m, e.x1, e.y1), b = applyM(m, e.x2, e.y2); o.x1 = a[0]; o.y1 = a[1]; o.x2 = b[0]; o.y2 = b[1]; }
    else if (e.type === 'polyline') o.points = e.points.map(function (p) { return applyM(m, p[0], p[1]); });
    else if (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse') {
      var c = applyM(m, e.cx, e.cy); o.cx = c[0]; o.cy = c[1];
      if (e.r) o.r = e.r * s; if (e.rx) { o.rx = e.rx * s; o.ry = e.ry * s; o.rot = (e.rot || 0) + rot; }
      if (e.start != null) { o.start = e.start + rot; o.end = e.end + rot; }
    } else if (e.type === 'point' || e.type === 'text') {
      var q = applyM(m, e.x, e.y); o.x = q[0]; o.y = q[1];
      if (e.height) o.height = e.height * s;
      if (e.rotation != null) o.rotation = e.rotation + rot;
    }
    return o;
  }
  function num(g, code, dflt) { var v = parseFloat(g[code]); return isNaN(v) ? (dflt || 0) : v; }
  function entityColor(g, layers) {
    if (g[420] !== undefined) { var n = parseInt(g[420], 10); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    if (g[62] !== undefined) { var c = aciToRgb(Math.abs(parseInt(g[62], 10))); if (c) return c; }
    var layer = g[8] || '0';
    if (layers[layer] && layers[layer].color) return layers[layer].color;
    return [0, 0, 0];
  }
  function cleanMText(s) {
    return String(s || '')
      .replace(/\\P/g, '\n').replace(/\\[A-Za-z][^;\\]*;/g, '')
      .replace(/[{}]/g, '').replace(/\\~/g, ' ').replace(/%%[dD]/g, '°')
      .replace(/%%[cC]/g, 'Ø').replace(/%%[pP]/g, '±').replace(/%%%/g, '%');
  }
  function buildEntity(cur, layers) {
    var g = cur.g, layer = g[8] || '0', color = entityColor(g, layers);
    switch (cur.type) {
      case 'LINE':
        return { type: 'line', layer: layer, color: color, x1: num(g, 10), y1: num(g, 20), x2: num(g, 11), y2: num(g, 21) };
      case 'CIRCLE':
        return { type: 'circle', layer: layer, color: color, cx: num(g, 10), cy: num(g, 20), r: num(g, 40) };
      case 'ARC':
        return { type: 'arc', layer: layer, color: color, cx: num(g, 10), cy: num(g, 20), r: num(g, 40),
          start: num(g, 50) * Math.PI / 180, end: num(g, 51) * Math.PI / 180 };
      case 'ELLIPSE': {
        var mx = num(g, 11), my = num(g, 21), ratio = num(g, 40, 1);
        return { type: 'ellipse', layer: layer, color: color, cx: num(g, 10), cy: num(g, 20),
          rx: Math.hypot(mx, my), ry: Math.hypot(mx, my) * ratio, rot: Math.atan2(my, mx),
          start: num(g, 41), end: num(g, 42, Math.PI * 2) };
      }
      case 'POINT':
        return { type: 'point', layer: layer, color: color, x: num(g, 10), y: num(g, 20) };
      case 'TEXT': case 'ATTRIB': case 'ATTDEF':
        return { type: 'text', layer: layer, color: color, x: num(g, 10), y: num(g, 20),
          height: num(g, 40, 2.5), rotation: num(g, 50) * Math.PI / 180, text: cleanMText(g[1] || '') };
      case 'MTEXT': {
        var txt = '';
        (cur.list || []).forEach(function (pr) { if (pr[0] === 3 || pr[0] === 1) txt += pr[1]; });
        return { type: 'text', layer: layer, color: color, x: num(g, 10), y: num(g, 20),
          height: num(g, 40, 2.5), rotation: num(g, 50) * Math.PI / 180, text: cleanMText(txt) };
      }
      case 'LWPOLYLINE': {
        var pts = [], bulges = [], cx = null;
        (cur.list || []).forEach(function (pr) {
          if (pr[0] === 10) cx = parseFloat(pr[1]);
          else if (pr[0] === 20 && cx !== null) { pts.push([cx, parseFloat(pr[1])]); bulges.push(0); cx = null; }
          else if (pr[0] === 42 && bulges.length) bulges[bulges.length - 1] = parseFloat(pr[1]) || 0;
        });
        if (pts.length < 2) return null;
        return { type: 'polyline', layer: layer, color: color, points: pts, bulges: bulges,
          closed: (parseInt(g[70] || '0', 10) & 1) === 1 };
      }
      case 'POLYLINE': {
        var vp = [], vb = [];
        (cur.sub || []).forEach(function (s) {
          if (s.type === 'VERTEX') { vp.push([num(s.g, 10), num(s.g, 20)]); vb.push(num(s.g, 42)); }
        });
        if (vp.length < 2) return null;
        return { type: 'polyline', layer: layer, color: color, points: vp, bulges: vb,
          closed: (parseInt(g[70] || '0', 10) & 1) === 1 };
      }
      case 'INSERT':
        return { type: 'insert', name: g[2] || '', x: num(g, 10), y: num(g, 20),
          sx: num(g, 41, 1) || 1, sy: num(g, 42, 1) || 1, rotation: num(g, 50) * Math.PI / 180 };
      case 'SPLINE': {
        var sp = [], sx2 = null;
        (cur.list || []).forEach(function (pr) {
          if (pr[0] === 11) sx2 = parseFloat(pr[1]);
          else if (pr[0] === 21 && sx2 !== null) { sp.push([sx2, parseFloat(pr[1])]); sx2 = null; }
        });
        if (sp.length < 2) return null;
        return { type: 'polyline', layer: layer, color: color, points: sp, bulges: sp.map(function () { return 0; }),
          closed: (parseInt(g[70] || '0', 10) & 1) === 1 };
      }
      case 'SOLID': case 'TRACE': case '3DFACE': {
        var q = [[num(g, 10), num(g, 20)], [num(g, 11), num(g, 21)], [num(g, 12), num(g, 22)], [num(g, 13), num(g, 23)]];
        return { type: 'polyline', layer: layer, color: color, points: q, bulges: [0, 0, 0, 0], closed: true, filled: true };
      }
      default: return null;
    }
  }

  /* ---------- 邊界 ---------- */
  function bounds(entities) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    function eat(x, y) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
    entities.forEach(function (e) {
      if (e.type === 'line') { eat(e.x1, e.y1); eat(e.x2, e.y2); }
      else if (e.type === 'polyline') e.points.forEach(function (p) { eat(p[0], p[1]); });
      else if (e.type === 'circle' || e.type === 'arc') { eat(e.cx - e.r, e.cy - e.r); eat(e.cx + e.r, e.cy + e.r); }
      else if (e.type === 'ellipse') { var r = Math.max(e.rx, e.ry); eat(e.cx - r, e.cy - r); eat(e.cx + r, e.cy + r); }
      else if (e.type === 'point' || e.type === 'text') eat(e.x, e.y);
    });
    if (!isFinite(minX)) return null;
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  /* ---------- CAD -> PDF ---------- */
  function arcPoints(cx, cy, r, start, end, ry, rot) {
    var sweep = end - start;
    while (sweep <= 0) sweep += Math.PI * 2;
    var n = Math.max(8, Math.ceil(sweep / (Math.PI / 36))), pts = [];
    for (var i = 0; i <= n; i++) {
      var a = start + sweep * i / n;
      var x = Math.cos(a) * r, y = Math.sin(a) * (ry == null ? r : ry);
      if (rot) { var c = Math.cos(rot), s = Math.sin(rot); var tx = x * c - y * s; y = x * s + y * c; x = tx; }
      pts.push([cx + x, cy + y]);
    }
    return pts;
  }
  function bulgePoints(p1, p2, bulge) {
    if (!bulge) return [p2];
    var dx = p2[0] - p1[0], dy = p2[1] - p1[1], d = Math.hypot(dx, dy);
    if (!d) return [p2];
    var theta = 4 * Math.atan(bulge), r = d / (2 * Math.sin(theta / 2));
    var mx = (p1[0] + p2[0]) / 2, my = (p1[1] + p2[1]) / 2;
    var h = r * Math.cos(theta / 2), ux = -dy / d, uy = dx / d;
    var cx = mx + ux * h * Math.sign(bulge) * (Math.cos(theta / 2) < 0 ? -1 : 1) * (bulge > 0 ? 1 : -1) * -1;
    // 圓心：中點沿法線偏移，方向由 bulge 符號決定
    cx = mx - ux * (d / 2) * (1 / bulge - bulge) / 2 * -1;
    var cy = my - uy * (d / 2) * (1 / bulge - bulge) / 2 * -1;
    var a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
    var pts = [], n = Math.max(4, Math.ceil(Math.abs(theta) / (Math.PI / 24)));
    for (var i = 1; i <= n; i++) {
      var a = a1 + theta * i / n;
      pts.push([cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a)]);
    }
    pts[pts.length - 1] = p2;
    return pts;
  }
  async function entitiesToPdf(PDFLib, entities, opts) {
    opts = opts || {};
    var b = bounds(entities);
    if (!b) throw new Error('圖面沒有可轉換的圖元');
    var doc = await PDFLib.PDFDocument.create();
    var font = null;
    if (opts.fontBytes && opts.fontkit) {
      try { doc.registerFontkit(opts.fontkit); font = await doc.embedFont(opts.fontBytes, { subset: true }); }
      catch (e) { font = null; }
    }
    if (!font) font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    var margin = 36;
    var w = Math.max(b.maxX - b.minX, 1e-6), h = Math.max(b.maxY - b.minY, 1e-6);
    var landscape = w >= h;
    var pageW = landscape ? 1190.55 : 841.89, pageH = landscape ? 841.89 : 1190.55; // A3
    if (opts.pageSize) { pageW = opts.pageSize[0]; pageH = opts.pageSize[1]; }
    var scale = Math.min((pageW - margin * 2) / w, (pageH - margin * 2) / h);
    var ox = margin + (pageW - margin * 2 - w * scale) / 2 - b.minX * scale;
    var oy = margin + (pageH - margin * 2 - h * scale) / 2 - b.minY * scale;
    var page = doc.addPage([pageW, pageH]);
    function X(x) { return ox + x * scale; }
    function Y(y) { return oy + y * scale; }
    function col(c) { c = c || [0, 0, 0]; return PDFLib.rgb(c[0] / 255, c[1] / 255, c[2] / 255); }
    var lw = Math.max(0.5, Math.min(2, scale * 0.25));
    function strokePath(pts, color, closed, filled) {
      if (pts.length < 2) return;
      var d = 'M ' + X(pts[0][0]).toFixed(2) + ' ' + (-Y(pts[0][1])).toFixed(2);
      for (var i = 1; i < pts.length; i++) d += ' L ' + X(pts[i][0]).toFixed(2) + ' ' + (-Y(pts[i][1])).toFixed(2);
      if (closed) d += ' Z';
      page.drawSvgPath(d, {
        x: 0, y: pageH, borderColor: col(color), borderWidth: lw,
        color: filled ? col(color) : undefined, opacity: filled ? 0.85 : undefined
      });
    }
    entities.forEach(function (e) {
      if (e.type === 'line') strokePath([[e.x1, e.y1], [e.x2, e.y2]], e.color);
      else if (e.type === 'polyline') {
        var pts = [e.points[0]];
        var count = e.closed ? e.points.length : e.points.length - 1;
        for (var i = 0; i < count; i++) {
          var p1 = e.points[i], p2 = e.points[(i + 1) % e.points.length];
          pts = pts.concat(bulgePoints(p1, p2, (e.bulges || [])[i] || 0));
        }
        strokePath(pts, e.color, e.closed, e.filled);
      }
      else if (e.type === 'circle') strokePath(arcPoints(e.cx, e.cy, e.r, 0, Math.PI * 2), e.color, true);
      else if (e.type === 'arc') strokePath(arcPoints(e.cx, e.cy, e.r, e.start, e.end), e.color);
      else if (e.type === 'ellipse') strokePath(arcPoints(e.cx, e.cy, e.rx, e.start || 0, e.end == null ? Math.PI * 2 : e.end, e.ry, e.rot), e.color);
      else if (e.type === 'point') page.drawCircle({ x: X(e.x), y: Y(e.y), size: 1.5, color: col(e.color) });
      else if (e.type === 'text' && e.text) {
        var size = Math.max(4, (e.height || 2.5) * scale);
        String(e.text).split('\n').forEach(function (line, li) {
          try {
            page.drawText(line, { x: X(e.x), y: Y(e.y) - li * size * 1.2, size: size, font: font,
              color: col(e.color), rotate: PDFLib.degrees((e.rotation || 0) * 180 / Math.PI) });
          } catch (err) { /* 字型缺字略過該行 */ }
        });
      }
    });
    doc.setTitle(opts.title || 'CAD 圖面');
    doc.setProducer('PWD-Editor');
    return doc.save();
  }

  /* ---------- 產生 DXF ---------- */
  function dxfEscape(s) {
    return String(s == null ? '' : s).replace(/[\r\n]+/g, ' ');
  }
  function entitiesToDxf(entities, layers) {
    var out = [];
    function p(code, val) { out.push(String(code), String(val)); }
    var layerNames = {};
    entities.forEach(function (e) { layerNames[e.layer || '0'] = e.color; });
    if (layers) Object.keys(layers).forEach(function (n) { if (!(n in layerNames)) layerNames[n] = layers[n].color; });
    layerNames['0'] = layerNames['0'] || [0, 0, 0];
    p(0, 'SECTION'); p(2, 'HEADER');
    p(9, '$ACADVER'); p(1, 'AC1015');
    p(9, '$DWGCODEPAGE'); p(3, 'ANSI_950');
    p(0, 'ENDSEC');
    p(0, 'SECTION'); p(2, 'TABLES');
    p(0, 'TABLE'); p(2, 'LAYER'); p(70, Object.keys(layerNames).length);
    Object.keys(layerNames).forEach(function (name) {
      p(0, 'LAYER'); p(2, dxfEscape(name) || '0'); p(70, 0); p(62, rgbToAci(layerNames[name])); p(6, 'Continuous');
    });
    p(0, 'ENDTAB'); p(0, 'ENDSEC');
    p(0, 'SECTION'); p(2, 'ENTITIES');
    function head(type, e) {
      p(0, type); p(8, dxfEscape(e.layer || '0'));
      if (e.color) p(62, rgbToAci(e.color));
    }
    entities.forEach(function (e) {
      if (e.type === 'line') {
        head('LINE', e); p(10, e.x1); p(20, e.y1); p(30, 0); p(11, e.x2); p(21, e.y2); p(31, 0);
      } else if (e.type === 'circle') {
        head('CIRCLE', e); p(10, e.cx); p(20, e.cy); p(30, 0); p(40, e.r);
      } else if (e.type === 'arc') {
        head('ARC', e); p(10, e.cx); p(20, e.cy); p(30, 0); p(40, e.r);
        p(50, e.start * 180 / Math.PI); p(51, e.end * 180 / Math.PI);
      } else if (e.type === 'ellipse') {
        head('ELLIPSE', e); p(10, e.cx); p(20, e.cy); p(30, 0);
        p(11, e.rx * Math.cos(e.rot || 0)); p(21, e.rx * Math.sin(e.rot || 0)); p(31, 0);
        p(40, e.rx ? e.ry / e.rx : 1); p(41, e.start || 0); p(42, e.end == null ? Math.PI * 2 : e.end);
      } else if (e.type === 'point') {
        head('POINT', e); p(10, e.x); p(20, e.y); p(30, 0);
      } else if (e.type === 'polyline') {
        head('LWPOLYLINE', e); p(90, e.points.length); p(70, e.closed ? 1 : 0);
        e.points.forEach(function (pt, i) {
          p(10, pt[0]); p(20, pt[1]);
          var bg = (e.bulges || [])[i];
          if (bg) p(42, bg);
        });
      } else if (e.type === 'text') {
        String(e.text || '').split('\n').forEach(function (line, li) {
          if (!line) return;
          head('TEXT', e); p(10, e.x); p(20, e.y - li * (e.height || 2.5) * 1.2); p(30, 0);
          p(40, e.height || 2.5); p(1, dxfEscape(line));
          if (e.rotation) p(50, e.rotation * 180 / Math.PI);
        });
      }
    });
    p(0, 'ENDSEC'); p(0, 'EOF');
    return out.join('\n') + '\n';
  }

  /* ---------- PDF 向量抽取（pdf.js operator list） ---------- */
  var PATH_OPS = { moveTo: 13, lineTo: 14, curveTo: 15, curveTo2: 16, curveTo3: 17, closePath: 18, rectangle: 19 };
  function extractPdfVectors(ops, OPS) {
    // 回傳 {paths:[{subpaths:[[[x,y]..]],closed,stroke:[r,g,b]|null,fill,width}], images:n}
    var paths = [], images = 0;
    var ctm = [1, 0, 0, 1, 0, 0], stack = [];
    var stroke = [0, 0, 0], fill = [0, 0, 0], lineWidth = 1;
    var pending = null; // constructPath 後等 painting op
    function mul(m, n) { // m ∘ n（先 n 後 m）以 pdf.js transform 語意：ctm = args × ctm
      return [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
        m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
        m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
    }
    function pt(x, y) { return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]; }
    function colorFrom(args, kind) {
      if (kind === 'gray') { var v = Math.round(args[0] * 255); return [v, v, v]; }
      if (kind === 'rgb') return args.slice(0, 3).map(function (v) { return Math.round(v * 255); });
      if (kind === 'cmyk') {
        var c = args[0], m = args[1], y = args[2], k = args[3];
        return [Math.round(255 * (1 - c) * (1 - k)), Math.round(255 * (1 - m) * (1 - k)), Math.round(255 * (1 - y) * (1 - k))];
      }
      return [0, 0, 0];
    }
    for (var i = 0; i < ops.fnArray.length; i++) {
      var fn = ops.fnArray[i], args = ops.argsArray[i] || [];
      if (fn === OPS.save) stack.push({ ctm: ctm.slice(), stroke: stroke, fill: fill, lineWidth: lineWidth });
      else if (fn === OPS.restore) { var s = stack.pop(); if (s) { ctm = s.ctm; stroke = s.stroke; fill = s.fill; lineWidth = s.lineWidth; } }
      else if (fn === OPS.transform) ctm = mul(args, ctm);
      else if (fn === OPS.setLineWidth) lineWidth = args[0];
      else if (fn === OPS.setStrokeRGBColor) stroke = colorFrom(args, 'rgb');
      else if (fn === OPS.setFillRGBColor) fill = colorFrom(args, 'rgb');
      else if (fn === OPS.setStrokeGray) stroke = colorFrom(args, 'gray');
      else if (fn === OPS.setFillGray) fill = colorFrom(args, 'gray');
      else if (fn === OPS.setStrokeCMYKColor) stroke = colorFrom(args, 'cmyk');
      else if (fn === OPS.setFillCMYKColor) fill = colorFrom(args, 'cmyk');
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) images++;
      else if (fn === OPS.constructPath) {
        var pathOps = args[0], coords = args[1], ci = 0;
        var subpaths = [], curPts = null, closed = false, curPt = null;
        function startSub(x, y) { curPts = [pt(x, y)]; subpaths.push(curPts); curPt = [x, y]; }
        for (var j = 0; j < pathOps.length; j++) {
          var op = pathOps[j];
          if (op === PATH_OPS.moveTo) { startSub(coords[ci], coords[ci + 1]); ci += 2; }
          else if (op === PATH_OPS.lineTo) {
            if (!curPts) startSub(coords[ci], coords[ci + 1]);
            else curPts.push(pt(coords[ci], coords[ci + 1]));
            curPt = [coords[ci], coords[ci + 1]]; ci += 2;
          } else if (op === PATH_OPS.curveTo || op === PATH_OPS.curveTo2 || op === PATH_OPS.curveTo3) {
            var npts = op === PATH_OPS.curveTo ? 3 : 2;
            var cp = [];
            for (var k = 0; k < npts; k++) { cp.push([coords[ci], coords[ci + 1]]); ci += 2; }
            if (!curPts) startSub(cp[0][0], cp[0][1]);
            var p0 = curPt || cp[0];
            var c1 = op === PATH_OPS.curveTo3 ? p0 : cp[0];
            var c2 = op === PATH_OPS.curveTo2 ? cp[1] : (op === PATH_OPS.curveTo ? cp[1] : cp[0]);
            var p3 = cp[cp.length - 1];
            for (var t = 1; t <= 12; t++) {
              var u = t / 12, v = 1 - u;
              var bx = v * v * v * p0[0] + 3 * v * v * u * c1[0] + 3 * v * u * u * c2[0] + u * u * u * p3[0];
              var by = v * v * v * p0[1] + 3 * v * v * u * c1[1] + 3 * v * u * u * c2[1] + u * u * u * p3[1];
              curPts.push(pt(bx, by));
            }
            curPt = p3;
          } else if (op === PATH_OPS.rectangle) {
            var rx = coords[ci], ry = coords[ci + 1], rw = coords[ci + 2], rh = coords[ci + 3]; ci += 4;
            subpaths.push([pt(rx, ry), pt(rx + rw, ry), pt(rx + rw, ry + rh), pt(rx, ry + rh)]);
            closed = true; curPts = null;
          } else if (op === PATH_OPS.closePath) closed = true;
        }
        pending = { subpaths: subpaths.filter(function (sp) { return sp.length >= 2; }), closed: closed };
      }
      else if (fn === OPS.stroke || fn === OPS.closeStroke || fn === OPS.fill || fn === OPS.eoFill ||
               fn === OPS.fillStroke || fn === OPS.eoFillStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) {
        if (pending && pending.subpaths.length) {
          var isFill = fn !== OPS.stroke && fn !== OPS.closeStroke;
          var isStroke = fn !== OPS.fill && fn !== OPS.eoFill;
          paths.push({ subpaths: pending.subpaths, closed: pending.closed || isFill,
            stroke: isStroke ? stroke : null, fill: isFill ? fill : null, width: lineWidth });
        }
        pending = null;
      }
      else if (fn === OPS.endPath || fn === OPS.clip || fn === OPS.eoClip) pending = null;
    }
    return { paths: paths, images: images };
  }
  function pdfPageToEntities(vec, textItems, pageIndex, yOffset) {
    var entities = [];
    var vLayer = 'PDF向量-第' + (pageIndex + 1) + '頁';
    var tLayer = 'PDF文字-第' + (pageIndex + 1) + '頁';
    vec.paths.forEach(function (path) {
      path.subpaths.forEach(function (sp) {
        var pts = sp.map(function (p) { return [p[0], p[1] + (yOffset || 0)]; });
        if (pts.length === 2 && !path.closed)
          entities.push({ type: 'line', layer: vLayer, color: path.stroke || path.fill || [0, 0, 0],
            x1: pts[0][0], y1: pts[0][1], x2: pts[1][0], y2: pts[1][1] });
        else
          entities.push({ type: 'polyline', layer: vLayer, color: path.stroke || path.fill || [0, 0, 0],
            points: pts, bulges: pts.map(function () { return 0; }), closed: !!path.closed, filled: !!path.fill && !path.stroke });
      });
    });
    (textItems || []).forEach(function (it) {
      if (!it.str || !it.str.trim()) return;
      var tr = it.transform || [1, 0, 0, 1, 0, 0];
      var size = Math.hypot(tr[2], tr[3]) || it.height || 10;
      entities.push({ type: 'text', layer: tLayer, color: [0, 0, 0],
        x: tr[4], y: tr[5] + (yOffset || 0), height: size,
        rotation: Math.atan2(tr[1], tr[0]), text: it.str });
    });
    return entities;
  }

  /* ---------- DWG adapter（@node-projects/acad-ts） ---------- */
  function cadColorToRgb(color, layerColor) {
    if (!color) return layerColor || [0, 0, 0];
    try {
      var idx = color._color;
      if (typeof idx === 'number') {
        if (idx === 256 || idx === 0) return layerColor || [0, 0, 0];
        if (idx > 255) return [(idx >> 16) & 255, (idx >> 8) & 255, idx & 255]; // true color 近似
        return aciToRgb(idx) || [0, 0, 0];
      }
    } catch (e) { /* ignore */ }
    return layerColor || [0, 0, 0];
  }
  function cadDocToEntities(doc) {
    var layerColors = {};
    try {
      for (var layer of doc.layers) layerColors[layer.name] = cadColorToRgb(layer.color, [0, 0, 0]);
    } catch (e) { /* ignore */ }
    var entities = [], skipped = {};
    function convert(list, m, depth) {
      for (var e of list) {
        var name = ({ LINE: 'Line', CIRCLE: 'Circle', ARC: 'Arc', ELLIPSE: 'Ellipse', POINT: 'Point',
          LWPOLYLINE: 'LwPolyline', POLYLINE: 'Polyline', TEXT: 'TextEntity', MTEXT: 'MText',
          INSERT: 'Insert', SPLINE: 'Spline', ATTRIB: 'AttributeEntity', ATTDEF: 'AttributeDefinition' })[e.objectName]
          || (e.constructor && e.constructor.name);
        var layerName = (e.layer && e.layer.name) || '0';
        var color = cadColorToRgb(e.color, layerColors[layerName]);
        var base = { layer: layerName, color: color };
        try {
          if (name === 'Line') entities.push(transformEntity(Object.assign(base,
            { type: 'line', x1: e.startPoint.x, y1: e.startPoint.y, x2: e.endPoint.x, y2: e.endPoint.y }), m));
          else if (name === 'Circle') entities.push(transformEntity(Object.assign(base,
            { type: 'circle', cx: e.center.x, cy: e.center.y, r: e.radius }), m));
          else if (name === 'Arc') entities.push(transformEntity(Object.assign(base,
            { type: 'arc', cx: e.center.x, cy: e.center.y, r: e.radius, start: e.startAngle, end: e.endAngle }), m));
          else if (name === 'Ellipse') {
            var major = e.majorAxisEndPoint || { x: e.majorAxis || 1, y: 0 };
            entities.push(transformEntity(Object.assign(base, { type: 'ellipse', cx: e.center.x, cy: e.center.y,
              rx: Math.hypot(major.x, major.y), ry: Math.hypot(major.x, major.y) * (e.minorAxisRatio || e.radiusRatio || 1),
              rot: Math.atan2(major.y, major.x), start: e.startParameter || 0,
              end: e.endParameter == null ? Math.PI * 2 : e.endParameter }), m));
          }
          else if (name === 'Point') entities.push(transformEntity(Object.assign(base,
            { type: 'point', x: e.location.x, y: e.location.y }), m));
          else if (name === 'LwPolyline') {
            var pts = [], bulges = [];
            for (var v of e.vertices) { pts.push([v.location.x, v.location.y]); bulges.push(v.bulge || 0); }
            if (pts.length >= 2) entities.push(transformEntity(Object.assign(base,
              { type: 'polyline', points: pts, bulges: bulges, closed: !!e.isClosed }), m));
          }
          else if (name === 'Polyline' || name === 'Polyline2D' || name === 'Polyline3D') {
            var vp = [], vb = [];
            for (var vtx of (e.vertices || [])) {
              var loc = vtx.location || vtx.position || vtx;
              vp.push([loc.x, loc.y]); vb.push(vtx.bulge || 0);
            }
            if (vp.length >= 2) entities.push(transformEntity(Object.assign(base,
              { type: 'polyline', points: vp, bulges: vb, closed: !!e.isClosed }), m));
          }
          else if (name === 'TextEntity' || name === 'MText' || name === 'AttributeEntity' || name === 'AttributeDefinition') {
            var ip = e.insertPoint || e.insertionPoint || { x: 0, y: 0 };
            entities.push(transformEntity(Object.assign(base, { type: 'text', x: ip.x, y: ip.y,
              height: e.height || 2.5, rotation: e.rotation || 0, text: cleanMText(e.value || e.text || '') }), m));
          }
          else if (name === 'Insert' && depth < 8) {
            var blk = e.block;
            if (blk && blk.entities) {
              var sx = e.xScale == null ? 1 : e.xScale, sy = e.yScale == null ? 1 : e.yScale;
              var rot = e.rotation || 0, cos = Math.cos(rot), sin = Math.sin(rot);
              var basePt = (blk.blockEntity && blk.blockEntity.basePoint) || { x: 0, y: 0 };
              var ip2 = e.insertPoint || { x: 0, y: 0 };
              var mm = { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy,
                e: ip2.x - (cos * sx * basePt.x - sin * sy * basePt.y),
                f: ip2.y - (sin * sx * basePt.x + cos * sy * basePt.y) };
              convert(blk.entities, compose(m, mm), depth + 1);
            }
          }
          else if (name === 'Spline') {
            var sp = [];
            for (var cp of (e.controlPoints || e.fitPoints || [])) sp.push([cp.x, cp.y]);
            if (sp.length >= 2) entities.push(transformEntity(Object.assign(base,
              { type: 'polyline', points: sp, bulges: sp.map(function () { return 0; }), closed: !!e.isClosed }), m));
          }
          else if (name) skipped[name] = (skipped[name] || 0) + 1;
        } catch (err) { skipped[name || '?'] = (skipped[name || '?'] || 0) + 1; }
      }
    }
    convert(doc.modelSpace.entities, null, 0);
    var layers = {};
    Object.keys(layerColors).forEach(function (n) { layers[n] = { color: layerColors[n] }; });
    return { entities: entities, layers: layers, skipped: skipped };
  }
  function dwgBytesToEntities(AcadTs, bytes) {
    var head = '';
    for (var i = 0; i < Math.min(6, bytes.length); i++) head += String.fromCharCode(bytes[i]);
    if (!/^AC1\d{3}$/.test(head))
      throw new Error('不是有效的 DWG 檔（檔頭 ' + (head || '空') + '）');
    var ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    var warnings = [];
    var doc = AcadTs.DwgReader.readFromStream(ab, function (sender, e) {
      if (e && e.message) warnings.push(e.message);
    });
    var r = cadDocToEntities(doc);
    r.version = head;
    r.warnings = warnings;
    return r;
  }
  function entitiesToDwgBytes(AcadTs, entities) {
    var doc = new AcadTs.CadDocument();
    doc.header.version = AcadTs.ACadVersion.AC1032;
    var layerMap = {};
    function getLayer(name, color) {
      name = (name || '0').replace(/[<>\/\\":;?*|=`,]/g, '_') || '0';
      if (name === '0') return null;
      if (!layerMap[name]) {
        var layer = new AcadTs.Layer();
        layer.name = name;
        try { layer.color = new AcadTs.Color(rgbToAci(color)); } catch (e) { /* ignore */ }
        doc.layers.add(layer);
        layerMap[name] = layer;
      }
      return layerMap[name];
    }
    function add(e, ent) {
      var layer = getLayer(e.layer, e.color);
      if (layer) ent.layer = layer;
      try { ent.color = new AcadTs.Color(rgbToAci(e.color)); } catch (err) { /* ignore */ }
      doc.modelSpace.entities.add(ent);
    }
    entities.forEach(function (e) {
      if (e.type === 'line') {
        var l = new AcadTs.Line();
        l.startPoint = new AcadTs.XYZ(e.x1, e.y1, 0); l.endPoint = new AcadTs.XYZ(e.x2, e.y2, 0);
        add(e, l);
      } else if (e.type === 'circle') {
        var c = new AcadTs.Circle(); c.center = new AcadTs.XYZ(e.cx, e.cy, 0); c.radius = e.r; add(e, c);
      } else if (e.type === 'arc') {
        var a = new AcadTs.Arc(); a.center = new AcadTs.XYZ(e.cx, e.cy, 0); a.radius = e.r;
        a.startAngle = e.start; a.endAngle = e.end; add(e, a);
      } else if (e.type === 'point') {
        var p = new AcadTs.Point(); p.location = new AcadTs.XYZ(e.x, e.y, 0); add(e, p);
      } else if (e.type === 'polyline') {
        var pl = new AcadTs.LwPolyline();
        e.points.forEach(function (pt, i) {
          var v = new AcadTs.LwPolylineVertex();
          v.location = new AcadTs.XY ? new AcadTs.XY(pt[0], pt[1]) : { x: pt[0], y: pt[1] };
          if ((e.bulges || [])[i]) v.bulge = e.bulges[i];
          pl.vertices.add ? pl.vertices.add(v) : pl.vertices.push(v);
        });
        pl.isClosed = !!e.closed;
        add(e, pl);
      } else if (e.type === 'text') {
        String(e.text || '').split('\n').forEach(function (line, li) {
          if (!line) return;
          var t = new AcadTs.TextEntity();
          t.insertPoint = new AcadTs.XYZ(e.x, e.y - li * (e.height || 2.5) * 1.2, 0);
          t.height = e.height || 2.5; t.value = line;
          if (e.rotation) t.rotation = e.rotation;
          add(e, t);
        });
      } else if (e.type === 'ellipse') {
        var el = new AcadTs.Ellipse();
        el.center = new AcadTs.XYZ(e.cx, e.cy, 0);
        el.majorAxisEndPoint = new AcadTs.XYZ(e.rx * Math.cos(e.rot || 0), e.rx * Math.sin(e.rot || 0), 0);
        el.minorAxisRatio = e.rx ? e.ry / e.rx : 1;
        el.startParameter = e.start || 0;
        el.endParameter = e.end == null ? Math.PI * 2 : e.end;
        add(e, el);
      }
    });
    return AcadTs.DwgWriter.writeToBuffer(doc);
  }

  var api = {
    parseDxf: parseDxf, entitiesToDxf: entitiesToDxf, entitiesToPdf: entitiesToPdf,
    bounds: bounds, extractPdfVectors: extractPdfVectors, pdfPageToEntities: pdfPageToEntities,
    dwgBytesToEntities: dwgBytesToEntities, entitiesToDwgBytes: entitiesToDwgBytes,
    cadDocToEntities: cadDocToEntities, aciToRgb: aciToRgb, rgbToAci: rgbToAci,
    DWG_VERSIONS: 'AC1009（R11/R12）至 AC1032（R2018）'
  };
  global.DxfCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
