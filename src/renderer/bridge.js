/* 繁中 PDF 編輯器：執行環境 bridge。
   同一份 renderer 介面跑在兩種殼層：
     Electron（fallback 版）：window.api 由 preload.js 提供，本檔不介入。
     Tauri（Rust 後端）：偵測 window.__TAURI__，把 window.api 介面
       對映到 Tauri invoke / dialog / opener plugin，介面操作方式不變。
   v12 全功能支援：Office/網頁轉 PDF、OCR、加密、簽章、簽章驗證、
   TSA、掃描器、監看資料夾、剪貼簿圖片皆有 Rust command 或前端
   等效實作，全部功能可用；各路徑品質限制見 ENGINE.md。 */
(function () {
  'use strict';
  var isTauri = typeof window !== 'undefined' && !!window.__TAURI__;
  window.__APP_RUNTIME__ = isTauri ? 'tauri' : 'electron';
  if (!isTauri || window.api) return;

  var invoke = window.__TAURI__.core.invoke;
  var Channel = window.__TAURI__.core.Channel;

  function bytesToBase64(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    var s = '';
    var CHUNK = 0x8000;
    for (var i = 0; i < u8.length; i += CHUNK)
      s += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
    return btoa(s);
  }
  function base64ToBytes(b64) {
    var bin = atob(b64 || '');
    var u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function fileResult(r) {
    return r ? { name: r.name, path: r.path, bytes: base64ToBytes(r.base64) } : null;
  }
  async function dialogOpen(options) {
    return invoke('plugin:dialog|open', { options: options });
  }
  async function dialogSave(options) {
    return invoke('plugin:dialog|save', { options: options });
  }
  async function readAsset(name) {
    try {
      var res = await fetch('assets/' + name);
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
    } catch (e) { /* 改走 Rust 資源讀取 */ }
    var r = await invoke('read_asset_base64', { name: name });
    return base64ToBytes(r.base64);
  }

  /* ---------- v12 全功能支援（前端等效實作） ----------
     Office/網頁：Rust 後端優先系統 LibreOffice/瀏覽器，內建解析回
     blocks 時在此以內嵌繁中字型排版成 PDF（品質限制見 note）。
     加密/簽章：前端 PDFLib + forge，與 Electron 主程序版同規格。
     OCR：系統 Tesseract CLI 優先，無則內建 WASM 引擎。
     監看資料夾：list_dir 輪詢 + 前端轉換。 */
  function assetUrl(rel) {
    try { return new URL(rel, document.baseURI).href; }
    catch (e) { return rel; }
  }
  var scriptCache = {};
  function loadScriptOnce(rel) {
    if (!scriptCache[rel]) {
      scriptCache[rel] = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = assetUrl(rel);
        s.onload = function () { resolve(true); };
        s.onerror = function () {
          delete scriptCache[rel];
          reject(new Error('無法載入內建元件：' + rel));
        };
        document.head.appendChild(s);
      });
    }
    return scriptCache[rel];
  }
  function cleanText(t) {
    return String(t == null ? '' : t)
      .replace(/\t/g, '    ')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  }

  async function renderBlocksToPdf(blocks, note, title) {
    var PDFLib = window.PDFLib;
    if (!PDFLib) throw new Error('PDF 引擎尚未載入，請稍候再試');
    var doc = await PDFLib.PDFDocument.create();
    if (window.fontkit) doc.registerFontkit(window.fontkit);
    var fontBytes = await readAsset('NotoSansTC-Regular.otf');
    var font = await doc.embedFont(fontBytes, { subset: true });
    if (title) { try { doc.setTitle(title); } catch (e) { /* ignore */ } }
    var PW = 595, PH = 842, MARGIN = 48, BOTTOM = 72;
    var contentW = PW - MARGIN * 2;
    var page = null, y = 0, pageHasContent = false;
    function footer() {
      if (!note || !page) return;
      var lines = wrapText(note, 7.5, contentW).slice(0, 2);
      lines.forEach(function (line, i) {
        page.drawText(line, {
          x: MARGIN, y: 40 - i * 10, size: 7.5, font: font,
          color: PDFLib.rgb(0.45, 0.45, 0.45)
        });
      });
    }
    function newPage() {
      footer();
      page = doc.addPage([PW, PH]);
      y = PH - MARGIN;
      pageHasContent = false;
    }
    function ensureSpace(h) {
      if (!page) newPage();
      if (y - h < BOTTOM && pageHasContent) newPage();
    }
    function textWidth(t, size) {
      try { return font.widthOfTextAtSize(t, size); }
      catch (e) { return t.length * size * 0.62; }
    }
    function wrapText(text, size, maxW) {
      var out = [];
      cleanText(text).split('\n').forEach(function (para) {
        if (!para) { out.push(''); return; }
        var line = '';
        for (var i = 0; i < para.length; i++) {
          var ch = para[i];
          if (line && textWidth(line + ch, size) > maxW) {
            out.push(line);
            line = ch === ' ' ? '' : ch;
          } else {
            line += ch;
          }
        }
        out.push(line);
      });
      return out;
    }
    function drawTextBlock(text, size, opts) {
      opts = opts || {};
      var indent = opts.indent || 0;
      var lineH = size * 1.55;
      var lines = wrapText(text, size, contentW - indent);
      lines.forEach(function (line, i) {
        ensureSpace(lineH);
        var prefix = (opts.bullet && i === 0) ? '• ' : '';
        if (line || prefix) {
          page.drawText(prefix + line, {
            x: MARGIN + indent, y: y - size, size: size, font: font,
            color: opts.gray ? PDFLib.rgb(0.35, 0.35, 0.35) : PDFLib.rgb(0.08, 0.08, 0.08)
          });
        }
        y -= lineH;
        pageHasContent = true;
      });
      y -= (opts.spaceAfter != null ? opts.spaceAfter : 5);
    }
    function drawTable(rows) {
      if (!rows || !rows.length) return;
      var cols = Math.max.apply(null, rows.map(function (r) { return r.length; }).concat([1]));
      var colW = contentW / cols;
      var size = 10, lineH = 14;
      rows.forEach(function (row, ri) {
        var cellLines = row.map(function (cell) {
          return wrapText(cell == null ? '' : String(cell), size, colW - 10);
        });
        var maxLines = Math.max.apply(null, cellLines.map(function (l) { return l.length; }).concat([1]));
        var rowH = Math.min(maxLines * lineH + 7, PH - MARGIN - BOTTOM);
        ensureSpace(rowH);
        var top = y;
        if (ri === 0) {
          page.drawRectangle({
            x: MARGIN, y: top - rowH, width: contentW, height: rowH,
            color: PDFLib.rgb(0.93, 0.93, 0.93)
          });
        }
        cellLines.forEach(function (lines, ci) {
          var maxShow = Math.floor((rowH - 7) / lineH);
          lines.slice(0, maxShow).forEach(function (line, li) {
            if (line) {
              page.drawText(line, {
                x: MARGIN + ci * colW + 5, y: top - size - 4 - li * lineH,
                size: size, font: font, color: PDFLib.rgb(0.08, 0.08, 0.08)
              });
            }
          });
          page.drawRectangle({
            x: MARGIN + ci * colW, y: top - rowH, width: colW, height: rowH,
            borderColor: PDFLib.rgb(0.65, 0.65, 0.65), borderWidth: 0.6
          });
        });
        y -= rowH;
        pageHasContent = true;
      });
      y -= 8;
    }
    async function drawImage(block) {
      var bytes = base64ToBytes(block.imageBase64 || '');
      var img = block.imageType === 'jpg'
        ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
      var scale = Math.min(contentW / img.width, 480 / img.height, 1.5);
      var w = img.width * scale, h = img.height * scale;
      ensureSpace(h + 8);
      page.drawImage(img, { x: MARGIN, y: y - h, width: w, height: h });
      y -= h + 8;
      pageHasContent = true;
    }
    newPage();
    for (var bi = 0; bi < (blocks || []).length; bi++) {
      var block = blocks[bi];
      switch (block.kind) {
        case 'h1': drawTextBlock(block.text, 22, { spaceAfter: 10 }); break;
        case 'h2': drawTextBlock(block.text, 17, { spaceAfter: 8 }); break;
        case 'h3': drawTextBlock(block.text, 14, { spaceAfter: 6 }); break;
        case 'slideTitle': drawTextBlock(block.text, 20, { spaceAfter: 10 }); break;
        case 'li': drawTextBlock(block.text, 11.5, { indent: 16, bullet: true, spaceAfter: 2 }); break;
        case 'quote': drawTextBlock(block.text, 11.5, { indent: 18, gray: true }); break;
        case 'pre': drawTextBlock(block.text, 10, { indent: 8, gray: true, spaceAfter: 8 }); break;
        case 'table': drawTable(block.rows); break;
        case 'image':
          try { await drawImage(block); }
          catch (e) { drawTextBlock('（圖片無法內嵌顯示）', 10, { gray: true }); }
          break;
        case 'hr':
          ensureSpace(14);
          page.drawLine({
            start: { x: MARGIN, y: y - 6 }, end: { x: PW - MARGIN, y: y - 6 },
            thickness: 0.8, color: PDFLib.rgb(0.7, 0.7, 0.7)
          });
          y -= 16; pageHasContent = true;
          break;
        case 'pageBreak':
          if (pageHasContent) newPage();
          break;
        default: drawTextBlock(block.text || '', 11.5, {});
      }
    }
    footer();
    return doc.save();
  }

  async function convertResultToPdf(r) {
    window.__lastConvertNote = r.note || '';
    try {
      document.dispatchEvent(new CustomEvent('convert-note', { detail: r }));
    } catch (e) { /* ignore */ }
    if (r.engine === 'builtin') {
      var bytes = await renderBlocksToPdf(r.blocks || [], r.note || '', r.title || '');
      return { bytes: bytes, title: r.title || '文件', engine: r.engine, note: r.note || '' };
    }
    return {
      bytes: base64ToBytes(r.base64 || ''), title: r.title || '文件',
      engine: r.engine, note: r.note || ''
    };
  }

  async function encryptPdfFrontend(bytes, opts) {
    var PDFLib = window.PDFLib;
    var doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
    var p = (opts && opts.permissions) || {};
    doc.encrypt({
      algorithm: opts.algorithm === 'AES-128' ? 'AES-128' : 'AES-256',
      userPassword: opts.userPassword || undefined,
      ownerPassword: opts.ownerPassword || opts.userPassword || undefined,
      permissions: {
        printing: p.print === false ? 'none' : 'highResolution',
        modifying: p.modify !== false,
        copying: p.copy !== false,
        annotating: p.annotate !== false,
        fillingForms: true,
        contentAccessibility: true,
        documentAssembly: p.modify !== false
      }
    });
    return doc.save();
  }

  function bytesToLatin1(bytes) {
    var s = '';
    var CHUNK = 0x8000;
    for (var i = 0; i < bytes.length; i += CHUNK)
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    return s;
  }

  async function signPdfFrontend(bytes, opts) {
    opts = opts || {};
    await loadScriptOnce('node_modules/node-forge/dist/forge.min.js');
    var forge = window.forge;
    if (!forge) throw new Error('簽章元件載入失敗，請重新開啟程式再試');
    var PDFLib = window.PDFLib;
    var doc = await PDFLib.PDFDocument.load(bytes);
    if (!doc.getPageCount()) throw new Error('文件沒有頁面，無法簽署');
    var page = doc.getPage(0);
    var ctx = doc.context;
    function pdfString(text) {
      text = String(text == null ? '' : text);
      return /[^\x00-\x7f]/.test(text)
        ? PDFLib.PDFHexString.fromText(text) : PDFLib.PDFString.of(text);
    }
    var byteRange = PDFLib.PDFArray.withContext(ctx);
    byteRange.push(PDFLib.PDFNumber.of(0));
    for (var i = 0; i < 3; i++) byteRange.push(PDFLib.PDFName.of('**********'));
    var sigRef = ctx.register(ctx.obj({
      Type: 'Sig', Filter: 'Adobe.PPKLite', SubFilter: 'adbe.pkcs7.detached',
      ByteRange: byteRange,
      Contents: PDFLib.PDFHexString.of('0'.repeat(16384)),
      Reason: pdfString(opts.reason || '文件簽署'),
      ContactInfo: pdfString(opts.contact || ''),
      Name: pdfString(opts.name || ''),
      Location: pdfString(opts.location || ''),
      M: PDFLib.PDFString.fromDate(new Date()),
      Prop_Build: { Filter: { Name: 'Adobe.PPKLite' } }
    }));
    var apRef = ctx.register(ctx.formXObject([], { BBox: [0, 0, 0, 0], Resources: {} }));
    var widgetRef = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Widget', FT: 'Sig', Rect: [0, 0, 0, 0],
      V: sigRef, T: PDFLib.PDFString.of('Signature1'), F: 132, P: page.ref,
      AP: { N: apRef }
    }));
    var annots = page.node.Annots();
    if (!annots) {
      annots = ctx.obj([]);
      page.node.set(PDFLib.PDFName.of('Annots'), annots);
    }
    annots.push(widgetRef);
    var acroForm = doc.catalog.lookup(PDFLib.PDFName.of('AcroForm'));
    if (acroForm && acroForm.lookup) {
      var fields = acroForm.lookup(PDFLib.PDFName.of('Fields'));
      if (fields && fields.push) fields.push(widgetRef);
      else acroForm.set(PDFLib.PDFName.of('Fields'), ctx.obj([widgetRef]));
      acroForm.set(PDFLib.PDFName.of('SigFlags'), PDFLib.PDFNumber.of(3));
    } else {
      doc.catalog.set(PDFLib.PDFName.of('AcroForm'),
        ctx.register(ctx.obj({ Fields: [widgetRef], SigFlags: 3 })));
    }
    var out = new Uint8Array(await doc.save({ useObjectStreams: false }));
    var text = bytesToLatin1(out);
    var contentsIdx = text.indexOf('/Contents <');
    if (contentsIdx < 0) throw new Error('簽章佔位建立失敗');
    var contentsStart = contentsIdx + '/Contents <'.length;
    var contentsEnd = contentsStart + 16384;
    var ranges = [0, contentsStart - 1, contentsEnd + 1, out.length - (contentsEnd + 1)];
    [ranges[1], ranges[2], ranges[3]].forEach(function (n) {
      text = text.replace('/**********', ' ' + String(n).padStart(10, ' '));
    });
    for (var ci = 0; ci < text.length; ci++) out[ci] = text.charCodeAt(ci) & 0xff;
    var content = new Uint8Array(ranges[1] + ranges[3]);
    content.set(out.subarray(ranges[0], ranges[0] + ranges[1]), 0);
    content.set(out.subarray(ranges[2], ranges[2] + ranges[3]), ranges[1]);

    var keys, cert;
    if (opts.p12Buffer) {
      var p12Der = forge.util.createBuffer(bytesToLatin1(new Uint8Array(opts.p12Buffer)));
      var p12Asn1 = forge.asn1.fromDer(p12Der);
      var p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, opts.p12Password || '');
      var certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag];
      var keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]
        || p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag];
      if (!certBags || !certBags.length || !keyBags || !keyBags.length)
        throw new Error('P12 檔案中找不到憑證或私鑰');
      cert = certBags[0].cert;
      keys = { privateKey: keyBags[0].key };
    } else {
      keys = forge.pki.rsa.generateKeyPair(2048);
      cert = forge.pki.createCertificate();
      cert.publicKey = keys.publicKey;
      cert.serialNumber = '01';
      cert.validity.notBefore = new Date();
      cert.validity.notAfter = new Date(Date.now() + 5 * 365 * 24 * 3600 * 1000);
      var attrs = [
        { name: 'commonName', value: forge.util.encodeUtf8(opts.name || 'PDF Editor TW User'),
          valueTagClass: forge.asn1.Type.UTF8STRING },
        { name: 'organizationName', value: 'Self Signed' }
      ];
      cert.setSubject(attrs);
      cert.setIssuer(attrs);
      cert.setExtensions([
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
        { name: 'extKeyUsage', emailProtection: true }
      ]);
      cert.sign(keys.privateKey, forge.md.sha256.create());
    }
    var p7 = forge.pkcs7.createSignedData();
    p7.content = forge.util.createBuffer(bytesToLatin1(content));
    p7.addCertificate(cert);
    p7.addSigner({
      key: keys.privateKey, certificate: cert,
      digestAlgorithm: forge.pki.oids.sha256,
      authenticatedAttributes: [
        { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
        { type: forge.pki.oids.messageDigest },
        { type: forge.pki.oids.signingTime, value: new Date() }
      ]
    });
    p7.sign({ detached: true });
    var derBinary = forge.asn1.toDer(p7.toAsn1()).getBytes();
    var hex = '';
    for (var hi = 0; hi < derBinary.length; hi++)
      hex += (derBinary.charCodeAt(hi) & 0xff).toString(16).padStart(2, '0');
    if (hex.length > 16384) throw new Error('簽章內容過大，無法嵌入');
    hex = hex.padEnd(16384, '0');
    for (var wi = 0; wi < hex.length; wi++)
      out[contentsStart + wi] = hex.charCodeAt(wi);
    return out;
  }

  /* OCR：CLI 優先，否則內建 WASM */
  var ocrState = { mode: null, worker: null, cancelled: false, progressCb: null };
  function collectOcrWords(data) {
    var words = [];
    function push(w) {
      if (w && w.text && w.bbox)
        words.push({ text: w.text, bbox: w.bbox, confidence: w.confidence });
    }
    (data.words || []).forEach(push);
    if (!words.length && data.blocks) {
      data.blocks.forEach(function (b) {
        (b.paragraphs || []).forEach(function (p) {
          (p.lines || []).forEach(function (l) { (l.words || []).forEach(push); });
        });
      });
    }
    return words;
  }
  async function ocrStartImpl(lang) {
    ocrState.cancelled = false;
    var langs = String(lang || 'chi_tra+eng').split('+').filter(Boolean);
    if (ocrState.mode && ocrState.lang === langs.join('+')) return true;
    if (ocrState.worker) { try { await ocrState.worker.terminate(); } catch (e) {} ocrState.worker = null; ocrState.mode = null; }
    try {
      var status = await invoke('ocr_status');
      if (status && status.cli && status.hasChiTra && status.hasEng) {
        ocrState.mode = 'cli';
        return true;
      }
    } catch (e) { /* 改走內建 WASM */ }
    try {
      await loadScriptOnce('node_modules/tesseract.js/dist/tesseract.min.js');
      var Tesseract = window.Tesseract;
      if (!Tesseract) throw new Error('OCR 元件載入失敗');
      ocrState.worker = await Tesseract.createWorker(langs, 1, {
        workerPath: assetUrl('node_modules/tesseract.js/dist/worker.min.js'),
        corePath: assetUrl('node_modules/tesseract.js-core'),
        langPath: assetUrl('node_modules/@tesseract.js-data'),
        gzip: true,
        cacheMethod: 'none',
        logger: function (m) {
          if (ocrState.progressCb && m.status === 'recognizing text')
            ocrState.progressCb(m.progress);
        }
      });
      ocrState.mode = 'wasm'; ocrState.lang = langs.join('+');
      return true;
    } catch (e) {
      ocrState.mode = null;
      ocrState.worker = null;
      throw new Error('OCR 引擎啟動失敗（' + (e && e.message ? e.message : e) +
        '）。替代方式：安裝 Tesseract OCR 並勾選繁體中文（chi_tra）與英文語言包後重新開啟程式，本程式會自動改用系統引擎；或先用其他工具辨識後把文字貼回。');
    }
  }

  /* 監看資料夾：輪詢 list_dir，檔案大小穩定後轉換到「已轉換」子資料夾 */
  var watchState = { timer: null, folder: null, seen: {}, cb: null, busy: false };
  var WATCH_EXTS = ['png', 'jpg', 'jpeg', 'docx', 'xlsx', 'csv', 'pptx', 'md', 'txt'];
  async function imageBytesToPdfFrontend(bytes, isPng) {
    var PDFLib = window.PDFLib;
    var doc = await PDFLib.PDFDocument.create();
    var img = isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    var w = 595;
    var h = Math.min(1684, Math.round(595 * img.height / img.width));
    var page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
    return doc.save();
  }
  async function watchPoll() {
    if (!watchState.folder || watchState.busy) return;
    watchState.busy = true;
    try {
      var entries = await invoke('list_dir', { path: watchState.folder });
      var sep = watchState.folder.indexOf('\\') >= 0 ? '\\' : '/';
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (entry.isDir) continue;
        var ext = (entry.name.split('.').pop() || '').toLowerCase();
        if (WATCH_EXTS.indexOf(ext) < 0) continue;
        var key = entry.path + '|' + entry.size + '|' + entry.mtimeMs;
        var prev = watchState.seen[entry.path];
        if (prev && prev.key === key && prev.done) continue;
        if (!prev || prev.key !== key) {
          // 第一次看到或檔案仍在寫入：記錄後下一輪確認大小穩定
          watchState.seen[entry.path] = { key: key, done: false };
          continue;
        }
        prev.done = true;
        try {
          var file = fileResult(await invoke('read_file_base64', { path: entry.path }));
          var pdfBytes;
          if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') {
            pdfBytes = await imageBytesToPdfFrontend(file.bytes, ext === 'png');
          } else {
            var r = await invoke('office_to_pdf', {
              name: entry.name, base64: bytesToBase64(file.bytes)
            });
            pdfBytes = (await convertResultToPdf(r)).bytes;
          }
          var stem = entry.name.replace(/\.[^.]+$/, '');
          var outPath = watchState.folder.replace(/[\\/]+$/, '') + sep +
            '已轉換' + sep + stem + '.pdf';
          await invoke('write_file_base64', {
            path: outPath, base64: bytesToBase64(pdfBytes)
          });
          if (watchState.cb) watchState.cb({ input: entry.path, output: outPath });
        } catch (err) {
          if (watchState.cb)
            watchState.cb({ input: entry.path, error: err.message || String(err) });
        }
      }
    } catch (e) { /* 資料夾暫時不可讀，下一輪再試 */ }
    watchState.busy = false;
  }

  window.api = {
    rustEngine: function (req) { return invoke('rust_engine', { req: req }); },
    llmChat: function (req) {
      var onDelta = new Channel();
      onDelta.onmessage = function (delta) {
        if (window.__llmDeltaHandler) window.__llmDeltaHandler({ id: req.id, delta: delta });
      };
      return invoke('llm_chat', {
        config: req.config, messages: req.messages, onDelta: onDelta,
        requestId: req.id || null
      });
    },
    /* #28 停止生成：通知 Rust 後端取消該請求（關閉 HTTP 連線） */
    llmChatCancel: function (id) {
      return invoke('llm_chat_cancel', { requestId: id });
    },
    llmTest: function (config) { return invoke('llm_test', { config: config }); },
    onLlmDelta: function (cb) { window.__llmDeltaHandler = cb; },

    /* v11 本機模型管理：Rust commands（core-lib models 模組），
       下載/pull 進度經 Channel 回前端，介面與 Electron 版相同。 */
    hfSearch: function (opts) { return invoke('hf_search', { opts: opts || {} }); },
    hfFiles: function (opts) { return invoke('hf_files', { opts: opts || {} }); },
    modelDownload: function (opts) {
      var onProgress = new Channel();
      onProgress.onmessage = function (p) {
        if (window.__modelProgressHandler) window.__modelProgressHandler(p);
      };
      return invoke('model_download', { opts: opts || {}, onProgress: onProgress });
    },
    modelCancel: function (id) { return invoke('model_cancel', { id: id }); },
    modelList: function (opts) { return invoke('model_list', { opts: opts || {} }); },
    modelStart: function (opts) {
      var onProgress = new Channel();
      onProgress.onmessage = function (p) {
        if (window.__modelProgressHandler) window.__modelProgressHandler(p);
      };
      return invoke('model_start', { opts: opts || {}, onProgress: onProgress });
    },
    modelStop: function () { return invoke('model_stop'); },
    modelDelete: function (opts) { return invoke('model_delete', { opts: opts || {} }); },
    modelStatus: function (opts) { return invoke('model_status', { opts: opts || {} }); },
    modelRuntimeInstall: function (opts) {
      var onProgress = new Channel();
      onProgress.onmessage = function (p) {
        if (window.__modelProgressHandler) window.__modelProgressHandler(p);
      };
      return invoke('model_runtime_install', { opts: opts || {}, onProgress: onProgress });
    },
    onModelDownloadProgress: function (cb) { window.__modelProgressHandler = cb; },

    openPdf: async function (multi) {
      var picked = await dialogOpen({
        title: '開啟 PDF', multiple: !!multi,
        filters: [{ name: 'PDF 檔案', extensions: ['pdf'] }]
      });
      if (!picked) return [];
      var paths = Array.isArray(picked) ? picked : [picked];
      var out = [];
      for (var i = 0; i < paths.length; i++)
        out.push(fileResult(await invoke('read_file_base64', { path: paths[i] })));
      return out;
    },
    openFiles: async function (opts) {
      opts = opts || {};
      var picked = await dialogOpen({
        title: opts.title || '開啟檔案', multiple: !!opts.multi,
        filters: opts.filters || [{ name: '所有檔案', extensions: ['*'] }]
      });
      if (!picked) return [];
      var paths = Array.isArray(picked) ? picked : [picked];
      var out = [];
      for (var i = 0; i < paths.length; i++)
        out.push(fileResult(await invoke('read_file_base64', { path: paths[i] })));
      return out;
    },
    readFilePath: async function (p) {
      try { return fileResult(await invoke('read_file_base64', { path: p })); }
      catch (e) { return null; }
    },
    openImage: async function () {
      var picked = await dialogOpen({
        title: '插入圖片', multiple: false,
        filters: [{ name: '圖片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'] }]
      });
      if (!picked) return null;
      var path = Array.isArray(picked) ? picked[0] : picked;
      var r = await invoke('read_file_base64', { path: path });
      var ext = (path.split('.').pop() || '').toLowerCase();
      var mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
      return { name: r.name, path: r.path,
        dataUrl: 'data:' + mime + ';base64,' + r.base64 };
    },
    savePdf: function (bytes, defaultName) { return saveAs(bytes, defaultName || '文件.pdf'); },
    saveFile: function (bytes, defaultName) { return saveAs(bytes, defaultName || '文件.bin'); },
    saveOverwrite: function (filePath, bytes, makeBackup) {
      return invoke('save_overwrite', {
        path: filePath, base64: bytesToBase64(bytes), makeBackup: makeBackup !== false
      });
    },
    chooseFolder: async function (title) {
      var picked = await dialogOpen({ title: title || '選擇資料夾', directory: true });
      return picked ? (Array.isArray(picked) ? picked[0] : picked) : null;
    },
    saveToFolder: async function (folder, files) {
      var saved = [];
      var sep = folder.indexOf('\\') >= 0 ? '\\' : '/';
      for (var i = 0; i < files.length; i++) {
        var safe = String(files[i].name).replace(/[\\/:*?"<>|]/g, '_');
        var p = folder.replace(/[\\/]+$/, '') + sep + safe;
        await invoke('write_file_base64', { path: p, base64: bytesToBase64(files[i].bytes) });
        saved.push(p);
      }
      return saved;
    },
    printPdf: function (bytes, opts) {
      opts = opts || {};
      return invoke('print_pdf', { base64: bytesToBase64(bytes),
        printer: opts.printer || null, copies: opts.copies || 1, duplex: opts.duplex || null });
    },
    listPrinters: function () { return invoke('list_printers', {}); },
    printImages: function (images, opts) {
      opts = opts || {};
      return invoke('print_images', { images: images,
        printer: opts.printer || null, copies: opts.copies || 1,
        duplex: opts.duplex || null, landscape: !!opts.landscape });
    },
    webSearch: function (opts) {
      opts = opts || {};
      return invoke('web_search', { query: opts.query || '',
        apiUrl: opts.apiUrl || null, apiKey: opts.apiKey || null });
    },
    printHtml: function () {
      return Promise.reject(new Error('Tauri 版以圖像直印指定印表機'));
    },
    readFont: function () { return readAsset('NotoSansTC-Regular.otf'); },
    readIcc: function () { return readAsset('sRGB.icc'); },
    openExternal: function (url) {
      return invoke('plugin:opener|open_url', { url: url, with: null });
    },
    emailDocument: function (opts) {
      return invoke('email_document', {
        name: opts.name, base64: bytesToBase64(opts.bytes), mailto: opts.mailto || null
      });
    },
    clipboardText: async function (text) {
      await navigator.clipboard.writeText(String(text || ''));
      return true;
    },
    clipboardImage: async function (dataUrl) {
      // 整頁快照沒作用（wang 實機）：整頁渲染耗時，await 後
      // navigator.clipboard.write 在 WebView2 常因啟用逾時/權限被拒。
      // 先走 Rust 原生 Windows 剪貼簿（CF_DIB），失敗才退回 Web API。
      var m = String(dataUrl || '').match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/);
      if (!m) throw new Error('圖片資料格式不正確，無法複製到剪貼簿');
      var mime = m[1] || 'image/png';
      var bytes = m[2] ? base64ToBytes(m[3])
        : new TextEncoder().encode(decodeURIComponent(m[3]));
      try {
        var bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
        var cv = document.createElement('canvas');
        cv.width = bmp.width; cv.height = bmp.height;
        var cx = cv.getContext('2d');
        cx.drawImage(bmp, 0, 0);
        var rgba = cx.getImageData(0, 0, cv.width, cv.height).data;
        await invoke('clipboard_write_image_rgba', {
          width: cv.width, height: cv.height,
          rgbaBase64: bytesToBase64(new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength))
        });
        return true;
      } catch (e) { /* 原生路徑失敗，退回 Web API */ }
      var blob = new Blob([bytes], { type: mime });
      var item = {};
      item[mime] = blob;
      await navigator.clipboard.write([new ClipboardItem(item)]);
      return true;
    },
    clipboardRead: async function () {
      var text = '';
      var imageDataUrl = null;
      try {
        if (navigator.clipboard && navigator.clipboard.read) {
          var items = await navigator.clipboard.read();
          for (var i = 0; i < items.length; i++) {
            var types = items[i].types || [];
            var imgType = types.filter(function (t) { return t.indexOf('image/') === 0; })[0];
            if (imgType && !imageDataUrl) {
              var blob = await items[i].getType(imgType);
              imageDataUrl = await new Promise(function (resolve) {
                var reader = new FileReader();
                reader.onload = function () { resolve(reader.result); };
                reader.onerror = function () { resolve(null); };
                reader.readAsDataURL(blob);
              });
            }
            if (types.indexOf('text/plain') >= 0 && !text) {
              try { text = await (await items[i].getType('text/plain')).text(); }
              catch (e) { /* 改用 readText */ }
            }
          }
        }
      } catch (e) { /* 權限不足或不支援圖片讀取，退回文字 */ }
      if (!text) {
        try { text = await navigator.clipboard.readText(); } catch (e) { /* ignore */ }
      }
      return { hasImage: !!imageDataUrl, imageDataUrl: imageDataUrl, text: text || '' };
    },
    storeGet: function () { return invoke('store_get'); },
    storeSet: function (data) { return invoke('store_set', { data: data }); },
    checkUpdate: function (url) { return invoke('http_get_json', { url: url }); },
    tsaRequest: async function (url, hashHex) {
      var r = await invoke('tsa_request', { url: url, hashHex: hashHex });
      return { status: r.status, granted: r.granted, genTime: r.genTime,
        tokenBytes: r.tokenBase64 ? base64ToBytes(r.tokenBase64) : null };
    },
    pendingOpen: async function () {
      var r = await invoke('pending_open');
      if (!r) return null;
      return { name: r.name, path: r.path, bytes: base64ToBytes(r.base64), page: r.page };
    },
    appVersion: function () { return invoke('app_version'); },
    openAppFolder: function () { return invoke('open_app_folder'); },
    openFolder: function (target) { return invoke('open_folder', { target: target || '' }); },

    /* v12 全功能：Rust command + 前端等效實作 */
    urlToPdf: async function (url) {
      var r = await invoke('web_to_pdf', { url: url, html: null });
      return (await convertResultToPdf(r)).bytes;
    },
    htmlToPdf: async function (html) {
      var r = await invoke('web_to_pdf', { url: null, html: html });
      return (await convertResultToPdf(r)).bytes;
    },
    ocrStart: function (lang) { return ocrStartImpl(lang); },
    ocrRecognize: async function (dataUrl) {
      if (ocrState.cancelled) throw new Error('已取消');
      if (!ocrState.mode) await ocrStartImpl();
      if (ocrState.mode === 'cli') {
        var mime = (String(dataUrl).match(/^data:([^;]+);/) || [])[1] || 'image/png';
        var base64 = String(dataUrl).split(',')[1] || '';
        return invoke('ocr_recognize_cli', { base64: base64, mime: mime });
      }
      var result = await ocrState.worker.recognize(
        dataUrl, {}, { text: true, blocks: true });
      if (ocrState.cancelled) throw new Error('已取消');
      return {
        text: result.data.text || '',
        words: collectOcrWords(result.data),
        engine: 'wasm'
      };
    },
    ocrCancel: async function () {
      ocrState.cancelled = true;
      if (ocrState.worker) {
        try { await ocrState.worker.terminate(); } catch (e) { /* ignore */ }
        ocrState.worker = null;
      }
      ocrState.mode = null;
      return true;
    },
    onOcrProgress: function (cb) { ocrState.progressCb = cb; },
    encryptPdf: function (bytes, opts) { return encryptPdfFrontend(bytes, opts); },
    signPdf: function (bytes, opts) { return signPdfFrontend(bytes, opts); },
    officeToPdf: async function (name, bytes) {
      var r = await invoke('office_to_pdf', {
        name: name, base64: bytesToBase64(bytes)
      });
      return convertResultToPdf(r);
    },
    scannerList: function () { return invoke('scanner_list'); },
    scannerScan: async function (opts) {
      var r = await invoke('scanner_scan', { opts: opts || {} });
      return { name: r.name, bytes: base64ToBytes(r.base64) };
    },
    verifySignatures: function (bytes) {
      return invoke('verify_signatures', {
        base64: bytesToBase64(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
      });
    },
    watchFolderStart: async function (folder) {
      if (watchState.timer) clearInterval(watchState.timer);
      watchState.folder = folder;
      watchState.seen = {};
      // 既有檔案視為已處理，只轉之後放入的新檔案（與 Electron 版相同）
      try {
        var entries = await invoke('list_dir', { path: folder });
        entries.forEach(function (entry) {
          watchState.seen[entry.path] = {
            key: entry.path + '|' + entry.size + '|' + entry.mtimeMs, done: true
          };
        });
      } catch (e) { /* 資料夾讀取失敗時輪詢會再試並回報 */ }
      watchState.timer = setInterval(watchPoll, 2000);
      return folder;
    },
    watchFolderStop: function () {
      if (watchState.timer) clearInterval(watchState.timer);
      watchState.timer = null;
      watchState.folder = null;
      return Promise.resolve(true);
    },
    onWatchConverted: function (cb) { watchState.cb = cb; }
  };

  async function saveAs(bytes, defaultName) {
    var ext = (String(defaultName).split('.').pop() || 'bin').toLowerCase();
    var picked = await dialogSave({
      title: '另存新檔', defaultPath: defaultName,
      filters: [{ name: ext.toUpperCase() + ' 檔案', extensions: [ext] },
        { name: '所有檔案', extensions: ['*'] }]
    });
    if (!picked) return null;
    await invoke('write_file_base64', { path: picked, base64: bytesToBase64(bytes) });
    return picked;
  }
})();
