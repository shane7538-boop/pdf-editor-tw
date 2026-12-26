# PWD-Editor v12.10.19（屏東萬丹PDF編輯器）

- 上方 AI 功能列「AI 面板」群組新增「模型管理」入口（wang 截圖指示：偏好設定紅框那顆也加到 AI 面板）。
- 點擊直接開啟既有模型管理（目前狀態／AI 跑在哪裡／我的模型／推薦下載／搜尋下載／進階設定），不必先進偏好設定；偏好設定原入口保留。
- 尚無已下載模型時的提示改指向上方 AI 功能列的模型管理。
- 英文／俄文字典同步（含按鈕 title）。
- 下載檔 `PWD-Editor-Windows-v12.10.19-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：ui-ai-ribbon 真實滑鼠 UI 測試（5 頁籤入口＋模型管理入口開啟／頁籤齊全／可關閉、內容保留、console error 0）、npm test 全套、cargo core，Windows CI 綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做，相關 issue 不 close。Egg W 回來後事後複驗本版合併。
