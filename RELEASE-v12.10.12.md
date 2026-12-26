# PWD-Editor v12.10.12（屏東萬丹PDF編輯器）

- 本機模型設定改**頁籤分類**：目前狀態／AI 跑在哪裡／我的模型／推薦下載／搜尋下載／進階設定；推薦下載與搜尋下載分開，不再一長頁捲到底。
- 推薦模型改 **gemma-4-E2B 優先推薦**（`unsloth/gemma-4-E2B-it-GGUF` 的 `gemma-4-E2B-it-Q3_K_M.gguf`），移除舊 Qwen2.5／Phi-3.5 推薦；高品質選項為 gemma-4-26B-A4B。
- 搜尋下載：輔助檔案改**使用者自行勾選**要下載哪個（不再灰色不可選），系統只備註作用與建議——mmproj 是視覺模型（建議下載）、MTP 是優先建議的加速、DFlash 是備選加速，MTP 與 DFlash 選一種就好、不用兩個一起下載。補下載輔助檔同樣列出全部輔助檔自行勾選。
- 我的模型：視覺模型與加速模型**都顯示建議**（★ 建議使用＋理由，加速 MTP 優先），版面分行不截斷；仍自行挑選、不自動配對。
- 含 v12.10.11 翻譯俄文殘留修復與書籤拖曳層級。
- 下載檔 `PWD-Editor-Windows-v12.10.12-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：aux-recommend 19 項、v11-model 95 項、npm test 全套與 cargo core、Windows CI（Windows tests＋Tauri build）綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做，相關 issue 不 close。Egg W 回來後事後複驗本版合併。
