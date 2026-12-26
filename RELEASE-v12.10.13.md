# PWD-Editor v12.10.13（屏東萬丹PDF編輯器）

- 修復介面語言切換在 Windows Tauri 版沒作用（#154）：偏好設定選 English 後介面仍全中文。真因是 Tauri 打包漏複製語言字典檔 `i18n-core.js`，字典載入失敗後語言套用被靜默跳過；Electron 版直接載入原始碼找得到檔案，所以先前測試綠燈卻漏掉。
- 補齊打包清單，並在前端組裝加缺檔檢查：打包後引用的 `lib/*.js`（含動態載入）缺任何一個就直接失敗，不再靜默失效。
- 新增以打包後前端（dist-tauri）跑的語言切換回歸測試：選 English 後偏好設定對話框、分類與主介面分頁變英文，切俄文、切回繁中還原；`i18n-test` 亦斷言打包清單含 `i18n-core.js` 且 renderer 引用的每個核心檔都有打包。
- 右上角設定旁新增語言切換鈕，每個語言前加國旗（🇹🇼 繁體中文、🇺🇸 English、🇷🇺 Русский、🌐 跟隨系統），與偏好設定同步、立即生效。
- 含 v12.10.12 本機模型設定頁籤、gemma-4-E2B 優先推薦與輔助檔自選。
- 下載檔 `PWD-Editor-Windows-v12.10.13-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：i18n-test（含 #154 打包斷言）、ui-tauri-i18n-test（dist-tauri 語言切換）、npm test 全套與 cargo core、Windows CI（Windows tests＋Tauri build）綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做（下載本版後偏好設定選 English，整個介面應立即變英文），#154 不 close。Egg W 回來後事後複驗本版合併。
