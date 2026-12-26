# PWD-Editor v12.10.21（屏東萬丹PDF編輯器）

- 隱藏命令視窗（wang 2026-12-26 影片回報：操作時一直有黑色命令視窗跳出來）：點 AI 設定、模型管理頁籤、啟動模型時不再彈窗。
- 真因：電腦規格偵測（system_specs）的 PowerShell 沒帶 CREATE_NO_WINDOW 隱藏旗標，且每次開模型管理就重跑一次；GPU 偵測與 llama-server 先前已隱藏。
- 修法：全部外部程序統一經 no_window_command 安靜運行（硬體/GPU 偵測、llama-server 啟動、Office 轉檔、OCR、掃描器、網頁轉 PDF、列印等），JS 端 spawn/execFile 維持 windowsHide。
- 電腦資訊只偵測一次快取存檔（與 JS 版共用家目錄快取檔），重開不重跑。
- 新增守門測試 no-cmd-window：Rust 直接 Command::new 或 JS spawn 未帶 windowsHide 就測試失敗，防止以後再漏。
- 下載檔 `PWD-Editor-Windows-v12.10.21-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：no-cmd-window 守門、npm test 全套、cargo core，Windows CI 綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認命令視窗不再跳出待做，相關 issue 不 close。Egg W 回來後事後複驗本版合併。
