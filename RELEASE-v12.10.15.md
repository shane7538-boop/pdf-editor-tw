# PWD-Editor v12.10.15（屏東萬丹PDF編輯器）

- LoRA 輔助檔補齊自選套用：搜尋／補下載輔助檔可自行勾選 LoRA，下載後不會自動套用；要到「我的模型」的 LoRA 選單自行挑選，啟動才會帶入，選「不使用」就不套用。AI 面板啟動也會讀同一份自選設定。
- LoRA 說明明寫不能單獨啟動、小檔案不誤標「太小疑似不適用」；已下載清單顯示 LoRA 可用與「自行挑選套用，不自動套用」。
- LoRA 載入失敗（含程序結束／逾時）會自動改為不用 LoRA 啟動並明說，主模型照常使用；退回順序為加速 → LoRA → 視覺。
- 視覺／加速／LoRA 每個選單後面都加「刪除」按鈕：未選檔案時停用，選了才可刪；刪除前確認明說只刪選到的那個檔案、不刪主模型和其他輔助檔且無法復原，刪除成功後清除相關選擇。後端只接受模型資料夾內的輔助檔 GGUF，拒絕用輔助檔刪除誤刪主模型。
- 下載檔 `PWD-Editor-Windows-v12.10.15-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：aux-recommend 26 passed、dflash-pair 16、llama-start-fallback 23 pass、ui-model-file-select 19 pass、npm test 全套 exit 0（i18n 1231）、cargo core 57 passed（1 ignored），Windows CI 綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做，相關 issue 不 close。Egg W 回來後事後複驗本版合併。
