# PWD-Editor v12.10.17（屏東萬丹PDF編輯器）

- 上方 AI 功能列新增「AI 面板」群組，把 AI 結果面板的 5 個頁籤也加到功能列：模型狀態／總結／翻譯／AI 對話／AI Agent／翻譯取代。
- 點擊任一入口會開啟 AI 結果面板並切到該頁籤；AI Agent 入口會把游標放進指令輸入框。切換不遺失已填的總結／翻譯結果與 AI 對話問題。
- 英文／俄文字典同步（「AI 面板」群組名稱；5 個頁籤名稱已於 v12.10.16 收錄）。
- 下載檔 `PWD-Editor-Windows-v12.10.17-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：ui-ai-ribbon 真實滑鼠 UI 測試（5 入口逐一點擊切頁籤、內容保留、console error 0）、npm test 全套、cargo core，Windows CI 綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做，相關 issue 不 close。Egg W 回來後事後複驗本版合併。
