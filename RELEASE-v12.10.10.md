# PWD-Editor v12.10.10

- 軟體名稱改為 **PWD-Editor**（PingtungWanDan PDF Editor 的縮寫）。
- 視窗標題、關於對話框、README 標題同步改為 PWD-Editor。
- 執行檔改為 `PWD-Editor.exe`，下載檔改為 `PWD-Editor-Windows-v12.10.10-Tauri.zip`，解壓後進入 `PWD-Editor-Tauri` 資料夾執行（同資料夾的 `WebView2Loader.dll`、`llama.cpp/`、`assets/` 都要留在旁邊）。
- 程式識別碼與使用者設定／已下載模型存放路徑保持不變，改名後舊設定與模型不會消失；「傳送到」安裝腳本同時支援新舊執行檔名。
- 含 v12.10.9 全部修復（本機模型翻譯、書籤全選、AI 智能書籤深度大綱選項）。

測試：npm test 全套與 Windows CI（Windows tests＋Tauri build）綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做，相關 issue 不 close。Egg W 回來後事後複驗本版合併。
