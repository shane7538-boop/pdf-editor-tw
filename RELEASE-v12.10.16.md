# PWD-Editor v12.10.16（屏東萬丹PDF編輯器）

- 全面補齊英文／俄文介面翻譯（#154）：wang 截圖指出的 Share 功能列（寄送 Email／作品集列印／覆寫儲存）、Review 功能列（動作編輯器／多文件搜尋／取代字型／各窗格）、左側窗格（順序／標籤／拼字）、AI 結果面板五頁籤、偏好設定殘留、模型管理各頁籤、檔案後台與狀態列訊息，切 English／Русский 後不再殘留中文（語言本名「🇹🇼 繁體中文」保留）。
- 真因一併修：括號後綴字串先前只翻前半、後綴中文原樣留下；語言選單被排除翻譯；最近檔案／附件清單排除範圍過大連提示文字都不翻。動態組合字串（計數、數字樣式、片語）新增後備翻譯。
- 字典由 636 條補至 1012 條（en/ru 完全對等、譯文不殘留中文）；新增守門測試：HTML title/placeholder/aria-label 全收錄、全介面實跑掃描（主介面＋偏好＋AI 五頁籤＋模型管理＋檔案後台，英俄皆零殘留、切回繁中還原）。
- 下載檔 `PWD-Editor-Windows-v12.10.16-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：i18n-test 4974 passed、ui-tauri-i18n 25 passed（dist-tauri 打包後前端掃描）、npm test 全套與 cargo core 見 PR，Windows CI 綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做，#154 不 close。Egg W 回來後事後複驗本版合併。
