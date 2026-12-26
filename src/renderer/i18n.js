/* 介面語言套用層：依偏好 uiLanguage（system/zh-Hant/en/ru）翻譯整個介面
   （分頁、功能區、窗格、偏好設定與其他對話框、選單、按鈕、title/placeholder）。
   原文以 WeakMap 保存，切回繁中可完整還原；文件內容區（頁面、書籤樹、
   縮圖、文件分頁名等使用者內容）不翻譯。動態產生的對話框由
   MutationObserver 監看，開啟當下即以目前語言顯示。 */
(function () {
  'use strict';
  var Core = window.I18nCore;
  if (!Core) return;
  var current = 'zh-Hant';
  var applying = false;
  var originals = new WeakMap(); // textNode -> {zh, applied}
  var attrOriginals = new WeakMap(); // element -> {attr: {zh, applied}}
  var EXCLUDE = '#viewer, #scroll-view, #docname, #doctabs, .outline-item, ' +
    '#annot-list, #attach-list .attach-item > span, ' +
    '#welcome-recent .recent-item, #bs-recent-list .bs-recent-item, ' +
    '#ai-output, .ai-result, script, style, canvas, ' +
    '[data-no-i18n]';

  function translateText(zh, locale) {
    // 字典整句收錄優先（#154：括號後綴邏輯曾搶先，後綴中文沒翻）
    if (Core.DICT[locale] && Core.DICT[locale][zh]) return Core.DICT[locale][zh];
    // 處理「檔案（F）」這類帶快捷鍵後綴
    var m = /^(.+?)(（[A-Z]）)$/.exec(zh);
    if (m) return Core.t(locale, m[1]) + ' (' + m[2].slice(1, -1) + ')';
    // 「（無設定）」等括號後綴：括號內也要翻；尾隨省略號保留
    m = /^(.+?)(\s*（([^）]*)）|\.\.\.|…)$/.exec(zh);
    if (m && Core.t(locale, m[1]) !== m[1]) {
      if (m[3] !== undefined) return Core.t(locale, m[1]) + ' (' + Core.t(locale, m[3]) + ')';
      return Core.t(locale, m[1]) + m[2];
    }
    return Core.t(locale, zh);
  }
  function excluded(el) {
    return !el || (el.closest && el.closest(EXCLUDE));
  }
  function applyTextNode(node, locale) {
    var raw = node.nodeValue;
    if (!raw || !raw.trim()) return;
    var rec = originals.get(node);
    if (!rec || (raw !== rec.applied && raw.trim() !== rec.zh)) {
      // 首次見到，或程式已換了新文字（例如上下/左右分割切換）：以現值為原文
      rec = { zh: raw.trim(), applied: raw };
      originals.set(node, rec);
    }
    if (!/[\u4e00-\u9fff]/.test(rec.zh)) return;
    var lead = raw.match(/^\s*/)[0], tail = raw.match(/\s*$/)[0];
    var next = lead + translateText(rec.zh, locale) + tail;
    rec.applied = next;
    if (node.nodeValue !== next) node.nodeValue = next;
  }
  function applyAttrs(el, locale) {
    ['title', 'placeholder', 'aria-label'].forEach(function (attr) {
      var val = el.getAttribute && el.getAttribute(attr);
      if (!val || !/[\u4e00-\u9fff]/.test(val)) {
        var r0 = attrOriginals.get(el);
        if (!(r0 && r0[attr] && val === r0[attr].applied)) return;
      }
      var recs = attrOriginals.get(el) || {};
      var rec = recs[attr];
      if (!rec || (val !== rec.applied && val !== rec.zh)) {
        rec = { zh: val, applied: val };
        recs[attr] = rec;
        attrOriginals.set(el, recs);
      }
      var next = translateText(rec.zh, locale);
      rec.applied = next;
      if (val !== next) el.setAttribute(attr, next);
    });
  }
  function applyTo(root, locale) {
    if (!root) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        return excluded(node.parentElement)
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (n) { applyTextNode(n, locale); });
    if (root.querySelectorAll) {
      root.querySelectorAll('[title], [placeholder], [aria-label]').forEach(function (el) {
        if (!excluded(el)) applyAttrs(el, locale);
      });
    }
  }
  function apply(prefs) {
    var pref = prefs && prefs.uiLanguage;
    current = Core.resolveLocale(pref, navigator.language);
    document.documentElement.lang = current;
    if (document.body) {
      document.body.dataset.uiLanguage = current;
      document.body.style.fontFamily = current === 'ru'
        ? '"Segoe UI", "Noto Sans", "Microsoft JhengHei", sans-serif' : '';
    }
    applying = true;
    try { applyTo(document.body, current); } finally { applying = false; }
    return current;
  }
  // 動態對話框（偏好設定、選單等）產生後立即翻譯成目前語言
  var pending = false;
  var observer = new MutationObserver(function () {
    if (applying || pending || current === 'zh-Hant') return;
    pending = true;
    requestAnimationFrame(function () {
      pending = false;
      applying = true;
      try { applyTo(document.body, current); } finally { applying = false; }
    });
  });
  if (document.body) observer.observe(document.body, { childList: true, subtree: true });
  window.I18n = { apply: apply, applyTo: applyTo, get: function () { return current; } };
  // 啟動先依系統語言，prefs 載入後由 applyPrefs 再套一次
  apply(null);
})();
