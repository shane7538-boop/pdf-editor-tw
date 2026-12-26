/* 介面語言套用層：依偏好 uiLanguage（system/zh-Hant/en/ru）翻譯
   分頁與主要按鈕文字/title；原文存 dataset.i18nZh，切回繁中可還原。
   未收錄字串保留繁中。 */
(function () {
  'use strict';
  var Core = window.I18nCore;
  if (!Core) return;
  var current = 'zh-Hant';
  function translateText(zh, locale) {
    // 處理「檔案（F）」這類帶快捷鍵後綴
    var m = /^(.+?)(（[A-Z]）)$/.exec(zh);
    if (m) return Core.t(locale, m[1]) + m[2];
    return Core.t(locale, zh);
  }
  function applyTo(root, locale) {
    root.querySelectorAll('#tabs .tab, #ribbon button, .pane-head, [data-i18n]').forEach(function (el) {
      if (el.children.length && !el.dataset.i18nZh) {
        // 有子元素（圖示+標籤 span）時只翻標籤節點
        el.querySelectorAll('span').forEach(function (sp) {
          if (!sp.children.length && sp.textContent.trim()) {
            if (!sp.dataset.i18nZh) sp.dataset.i18nZh = sp.textContent.trim();
            sp.textContent = translateText(sp.dataset.i18nZh, locale);
          }
        });
      } else if (el.textContent.trim()) {
        if (!el.dataset.i18nZh) el.dataset.i18nZh = el.textContent.trim();
        el.textContent = translateText(el.dataset.i18nZh, locale);
      }
      if (el.title) {
        if (!el.dataset.i18nTitleZh) el.dataset.i18nTitleZh = el.title;
        el.title = translateText(el.dataset.i18nTitleZh, locale);
      }
    });
  }
  function apply(prefs) {
    var pref = prefs && prefs.uiLanguage;
    current = Core.resolveLocale(pref, navigator.language);
    document.documentElement.lang = current;
    document.body.dataset.uiLanguage = current;
    document.body.style.fontFamily = current === 'ru'
      ? '"Segoe UI", "Noto Sans", "Microsoft JhengHei", sans-serif' : '';
    applyTo(document, current);
    return current;
  }
  window.I18n = { apply: apply, get: function () { return current; } };
  // 啟動先依系統語言，prefs 載入後由 applyPrefs 再套一次
  apply(null);
})();
