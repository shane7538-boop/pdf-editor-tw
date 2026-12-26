/* 介面多國語言核心：繁體中文（台灣）/ English / Русский。
   純邏輯，renderer 與 node 測試共用。字典以繁中原文為 key，
   未收錄字串誠實保留繁中（深層對話框逐步補齊）。 */
(function (global) {
  'use strict';
  var LOCALES = ['zh-Hant', 'en', 'ru'];
  var DICT = {
    en: {
      '檔案': 'File', '首頁': 'Home', '視圖': 'View', '註解': 'Comment',
      '保護': 'Protect', '表單': 'Form', '組織': 'Organize', '轉換': 'Convert',
      '分享': 'Share', '重新檢視': 'Review', '輔助功能': 'Accessibility',
      '書籤': 'Bookmarks', '幫助': 'Help', '手工具': 'Hand Tool', '格式': 'Format',
      '開啟': 'Open', '儲存': 'Save', '另存新檔': 'Save As', '列印': 'Print',
      '關閉': 'Close', '取消': 'Cancel', '確定': 'OK', '套用': 'Apply',
      '刪除': 'Delete', '新增': 'Add', '編輯': 'Edit', '搜尋': 'Search',
      '偏好設定': 'Preferences', '設定': 'Settings', '語言': 'Language',
      '圖示大小': 'Icon Size', '文字顯示': 'Label Display', '小': 'Small',
      '中': 'Medium', '大': 'Large', '特大': 'Extra Large', '自訂': 'Custom',
      '圖示+文字': 'Icon + Text', '僅圖示': 'Icon Only', '僅文字': 'Text Only',
      '復原': 'Undo', '重做': 'Redo', '複製': 'Copy', '貼上': 'Paste',
      '剪下': 'Cut', '全選': 'Select All', '放大': 'Zoom In', '縮小': 'Zoom Out',
      '上一頁': 'Previous Page', '下一頁': 'Next Page', '頁面': 'Pages',
      '縮圖': 'Thumbnails', '目錄': 'Outline', '附件': 'Attachments',
      '深色模式': 'Dark Mode', '淺色模式': 'Light Mode'
    },
    ru: {
      '檔案': 'Файл', '首頁': 'Главная', '視圖': 'Вид', '註解': 'Комментарий',
      '保護': 'Защита', '表單': 'Форма', '組織': 'Организация', '轉換': 'Преобразование',
      '分享': 'Поделиться', '重新檢視': 'Проверка', '輔助功能': 'Спец. возможности',
      '書籤': 'Закладки', '幫助': 'Справка', '手工具': 'Рука', '格式': 'Формат',
      '開啟': 'Открыть', '儲存': 'Сохранить', '另存新檔': 'Сохранить как', '列印': 'Печать',
      '關閉': 'Закрыть', '取消': 'Отмена', '確定': 'ОК', '套用': 'Применить',
      '刪除': 'Удалить', '新增': 'Добавить', '編輯': 'Изменить', '搜尋': 'Поиск',
      '偏好設定': 'Параметры', '設定': 'Настройки', '語言': 'Язык',
      '圖示大小': 'Размер значков', '文字顯示': 'Отображение текста', '小': 'Маленький',
      '中': 'Средний', '大': 'Большой', '特大': 'Очень большой', '自訂': 'Пользовательский',
      '圖示+文字': 'Значок + текст', '僅圖示': 'Только значок', '僅文字': 'Только текст',
      '復原': 'Отменить', '重做': 'Повторить', '複製': 'Копировать', '貼上': 'Вставить',
      '剪下': 'Вырезать', '全選': 'Выбрать всё', '放大': 'Увеличить', '縮小': 'Уменьшить',
      '上一頁': 'Предыдущая страница', '下一頁': 'Следующая страница', '頁面': 'Страницы',
      '縮圖': 'Миниатюры', '目錄': 'Оглавление', '附件': 'Вложения',
      '深色模式': 'Тёмная тема', '淺色模式': 'Светлая тема'
    }
  };
  function resolveLocale(pref, systemLang) {
    if (LOCALES.indexOf(pref) >= 0) return pref;
    var s = String(systemLang || '').toLowerCase();
    if (s.indexOf('zh') === 0) return 'zh-Hant';
    if (s.indexOf('ru') === 0) return 'ru';
    return 'en';
  }
  function t(locale, zh) {
    if (locale === 'zh-Hant' || !DICT[locale]) return zh;
    return DICT[locale][zh] || zh;
  }
  var api = { LOCALES: LOCALES, DICT: DICT, resolveLocale: resolveLocale, t: t };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.I18nCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
