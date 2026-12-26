# PWD-Editor v12.10.22（屏東萬丹PDF編輯器）

- 隱藏命令視窗（wang 2026-12-26 影片回報、16:41 強調全部隱藏）：點 AI 設定、模型管理頁籤、啟動模型時不再彈出黑色命令視窗。
- 真因：電腦規格偵測（system_specs）的 PowerShell 沒帶 CREATE_NO_WINDOW 隱藏旗標，且每次開模型管理就重跑一次。
- 修法：全部外部程序統一經 no_window_command 安靜運行（硬體/GPU 偵測、llama-server 啟動、Office 轉檔、OCR、掃描器、網頁轉 PDF、列印等），JS 端 spawn/execFile 維持 windowsHide。
- 電腦資訊只偵測一次快取存檔（與 JS 版共用家目錄快取檔），重開不重跑。
- 新增守門測試 no-cmd-window 掃描 Rust/JS 全部 spawn 點，未隱藏就測試失敗。
- 下載檔 `PWD-Editor-Windows-v12.10.22-Tauri.zip`，執行檔 `PWD-Editor.exe`。

測試：no-cmd-window 守門、npm test 全套、cargo core，Windows CI 綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認命令視窗不再跳出待做，#211 不 close。Egg W 回來後事後複驗。
