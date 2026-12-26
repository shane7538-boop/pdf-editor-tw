# PWD-Editor v12.10.21（屏東萬丹PDF編輯器）

- 快照貼上維持框選原尺寸（wang 2026-12-26 回報，#99）：快照／複製時記住 PDF 尺寸，貼回原大小，不再被上限縮小；整頁快照貼上維持整頁尺寸。
- Windows 擷取圖貼上以 96dpi 換算尺寸，不再像素當 pt 變大；插入圖片檔同樣換算。
- 調整圖片大小後複製保留尺寸：Ctrl+C／右鍵「複製圖片（保留大小）」，貼出維持調整後大小。英文／俄文字典同步。
- 下載檔 `PWD-Editor-Windows-v12.10.21-Tauri.zip`，執行檔 `PWD-Editor.exe`；識別碼與設定／模型路徑不變。

測試：ui-snapshot（含三情境尺寸斷言）、npm test 全套、cargo core，Windows CI 綠燈後由 CI 打包發版。
誠實未測：wang Windows 實機確認待做，#99 不 close。Egg W 回來後事後複驗本版合併。
