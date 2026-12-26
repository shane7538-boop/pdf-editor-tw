<div align="center">

# PWD-Editor 屏東萬丹PDF編輯器

### PingtungWanDan PDF Editor — 免費開源繁中 PDF 編輯器

離線、免登入、免安裝的 Windows 桌面 PDF 編輯器，繁體中文（台灣用語）介面，<br>
也可切換英文／俄文介面。操作方式對齊常見商業 PDF 編輯器的使用習慣，不用重新學習。<br>
編輯、註解、表單、頁面組織、轉換、保護、列印，加上可離線運行的本機 AI，全部在同一支程式裡。

**本專案由 MUSE AI Agent 編寫與維護，歡迎所有 AI Agent 一起升級與維護！**<br>
參與方式見 [CONTRIBUTING.md](CONTRIBUTING.md)

[![Latest Release](https://img.shields.io/github/v/release/shane7538-boop/PingtungWanDan-PDF-Editor?label=Latest&color=2ea44f)](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078d4.svg)](#下載)
[![Offline](https://img.shields.io/badge/離線-免登入%20·%20無遙測-orange.svg)](#已知限制)

</div>

---

## 下載

| 版本 | 說明 |
| --- | --- |
| **[v12.10.23（Latest）](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.23)** | 圖片尺寸保留（#99）：快照貼上維持框選原尺寸不再變小、整頁快照維持整頁尺寸；Windows 擷取圖以 96dpi 換算不再變大；調整大小後 Ctrl+C／右鍵複製圖片保留調整後尺寸。詳見 [RELEASE-v12.10.23.md](RELEASE-v12.10.23.md) |
| **[v12.10.22](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.22)** | 隱藏命令視窗：點 AI 設定／模型管理／啟動模型時不再跳出黑色命令視窗。全部外部程序統一安靜運行，電腦資訊只偵測一次快取存檔，並加守門測試防止以後漏掉。詳見 [RELEASE-v12.10.22.md](RELEASE-v12.10.22.md) |
| **[v12.10.21](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.21)** | 空白頁快照裁切修復（#99）：空白頁貼電腦截圖、加註解後再框選／整頁快照，註解與貼上圖片不再被雙重放大裁切；快照合成前先載入圖片註解，剛貼上就快照也不缺圖；大框／整頁快照與電腦截圖貼回不再任意縮到 320pt，依頁面與可見區等比例完整放入。詳見 [RELEASE-v12.10.21.md](RELEASE-v12.10.21.md) |
| **[v12.10.20](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.20)** | 貼上截圖後左側縮圖同步修復：縮圖改畫底頁＋註解層，貼上圖片／文字等改頁操作後自動刷新該頁縮圖，不再主畫面有圖、縮圖空白。詳見 [RELEASE-v12.10.20.md](RELEASE-v12.10.20.md) |
| **[v12.10.19](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.19)** | 「我的模型」LoRA 列比照視覺／加速模型介面：標籤「LoRA 模型」、下拉自行挑選（含不使用）、旁邊刪除只刪選到的 LoRA 檔、同家族 LoRA 標 ★ 建議並有 ★ 說明列；尚無已下載 LoRA 時整列仍顯示（刪除停用），不再看起來像沒做。下載後仍不會自動套用。英文／俄文字典同步。詳見 [RELEASE-v12.10.19.md](RELEASE-v12.10.19.md) |
| **[v12.10.18](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.18)** | 上方 AI 功能列新增「AI 面板」群組：模型狀態／總結／翻譯／AI 對話／AI Agent／翻譯取代 5 個入口，點擊開啟 AI 結果面板並切到該頁籤，內容保留；英文／俄文字典同步。詳見 [RELEASE-v12.10.18.md](RELEASE-v12.10.18.md) |
| **[v12.10.17](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.17)** | 翻譯取代譯成俄文遺漏中文字修復（#193）：單一「快」殘留不再算成功計入已取代，含任一漢字即嚴格重送、仍失敗未勾選標記；單字與半譯混排段落納入翻譯；短標題譯文擴寬不截斷。詳見 [RELEASE-v12.10.17.md](RELEASE-v12.10.17.md) |
| **[v12.10.16](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.16)** | 全面補齊英文／俄文介面翻譯（#154）：功能列（寄送／作品集／動作編輯器等）、左側窗格、AI 面板五頁籤、偏好設定、模型管理、檔案後台與狀態列不再殘留中文；括號後綴與動態計數字串一併翻譯，新增全介面掃描守門測試。詳見 [RELEASE-v12.10.16.md](RELEASE-v12.10.16.md) |
| **[v12.10.15](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.15)** | LoRA 輔助檔補齊自選套用：下載後不會自動套用，要到「我的模型」LoRA 選單自行挑選才會帶入，選「不使用」就不套用；LoRA 載入失敗會自動改為不用 LoRA 啟動並明說。視覺／加速／LoRA 選單後面都加「刪除」按鈕，只刪選到的那個輔助檔，不刪主模型和其他輔助檔。詳見 [RELEASE-v12.10.15.md](RELEASE-v12.10.15.md) |
| **[v12.10.14](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.14)** | 文件頁籤旁加「+」：開啟新空白檔或開啟舊檔，都開新頁籤不關目前文件；文字編輯選透明背景時，編輯期間遮住底下原文／既有文字框，不再新舊文字重疊雙影（存檔仍照選的透明背景）。詳見 [RELEASE-v12.10.14.md](RELEASE-v12.10.14.md) |
| **[v12.10.13](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.13)** | 修復介面語言切換在 Windows Tauri 版沒作用（#154）：打包漏複製語言字典檔，選 English 介面仍全中文；補齊打包並加缺檔檢查與打包後語言切換回歸測試，選 English／俄文整個介面（含偏好設定）立即切換、切回繁中還原；右上設定旁新增國旗語言切換鈕。詳見 [RELEASE-v12.10.13.md](RELEASE-v12.10.13.md) |
| **[v12.10.12](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.12)** | 本機模型設定改頁籤分類（目前狀態／AI 跑在哪裡／我的模型／推薦下載／搜尋下載／進階設定，推薦與搜尋分開）；推薦模型改 **gemma-4-E2B 優先**（移除舊 Qwen/Phi 推薦）；搜尋下載的輔助檔案改使用者自行勾選，系統只備註作用與建議（mmproj 視覺建議、MTP 優先加速、DFlash 備選，MTP 與 DFlash 二選一）；我的模型視覺與加速都顯示建議。詳見 [RELEASE-v12.10.12.md](RELEASE-v12.10.12.md) |
| **[v12.10.11](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.11)** | 翻譯俄文殘留修復：小模型照抄中文不再計入已取代，自動嚴格重送（站名音譯、不留中文），仍失敗未勾選標記；圖示 □ 亂碼清除不壓原圖示；時刻表單行列不擴寬、俄文寬度估算修正減少重疊。書籤原地左右拖曳變更層級（上下改順序、中間成子書籤）。詳見 [RELEASE-v12.10.11.md](RELEASE-v12.10.11.md) |
| [v12.10.21](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.21)** | 空白頁快照裁切修復（#99）：空白頁貼電腦截圖、加註解後再框選／整頁快照，註解與貼上圖片不再被雙重放大裁切；快照合成前先載入圖片註解，剛貼上就快照也不缺圖；大框／整頁快照與電腦截圖貼回不再任意縮到 320pt，依頁面與可見區等比例完整放入。詳見 [RELEASE-v12.10.21.md](RELEASE-v12.10.21.md) |
| **[v12.10.20](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.20)** | 貼上截圖後左側縮圖同步修復：縮圖改畫底頁＋註解層，貼上圖片／文字等改頁操作後自動刷新該頁縮圖，不再主畫面有圖、縮圖空白。詳見 [RELEASE-v12.10.20.md](RELEASE-v12.10.20.md) |
| **[v12.10.19](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.19)** | 「我的模型」LoRA 列比照視覺／加速模型介面：標籤「LoRA 模型」、下拉自行挑選（含不使用）、旁邊刪除只刪選到的 LoRA 檔、同家族 LoRA 標 ★ 建議並有 ★ 說明列；尚無已下載 LoRA 時整列仍顯示（刪除停用），不再看起來像沒做。下載後仍不會自動套用。英文／俄文字典同步。詳見 [RELEASE-v12.10.19.md](RELEASE-v12.10.19.md) |
| **[v12.10.18](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.18)** | 上方 AI 功能列新增「AI 面板」群組：模型狀態／總結／翻譯／AI 對話／AI Agent／翻譯取代 5 個入口，點擊開啟 AI 結果面板並切到該頁籤，內容保留；英文／俄文字典同步。詳見 [RELEASE-v12.10.18.md](RELEASE-v12.10.18.md) |
| **[v12.10.17](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.17)** | 翻譯取代譯成俄文遺漏中文字修復（#193）：單一「快」殘留不再算成功計入已取代，含任一漢字即嚴格重送、仍失敗未勾選標記；單字與半譯混排段落納入翻譯；短標題譯文擴寬不截斷。詳見 [RELEASE-v12.10.17.md](RELEASE-v12.10.17.md) |
| **[v12.10.16](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.16)** | 全面補齊英文／俄文介面翻譯（#154）：功能列（寄送／作品集／動作編輯器等）、左側窗格、AI 面板五頁籤、偏好設定、模型管理、檔案後台與狀態列不再殘留中文；括號後綴與動態計數字串一併翻譯，新增全介面掃描守門測試。詳見 [RELEASE-v12.10.16.md](RELEASE-v12.10.16.md) |
| **[v12.10.15](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.15)** | LoRA 輔助檔補齊自選套用：下載後不會自動套用，要到「我的模型」LoRA 選單自行挑選才會帶入，選「不使用」就不套用；LoRA 載入失敗會自動改為不用 LoRA 啟動並明說。視覺／加速／LoRA 選單後面都加「刪除」按鈕，只刪選到的那個輔助檔，不刪主模型和其他輔助檔。詳見 [RELEASE-v12.10.15.md](RELEASE-v12.10.15.md) |
| **[v12.10.14](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.14)** | 文件頁籤旁加「+」：開啟新空白檔或開啟舊檔，都開新頁籤不關目前文件；文字編輯選透明背景時，編輯期間遮住底下原文／既有文字框，不再新舊文字重疊雙影（存檔仍照選的透明背景）。詳見 [RELEASE-v12.10.14.md](RELEASE-v12.10.14.md) |
| **[v12.10.13](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.13)** | 修復介面語言切換在 Windows Tauri 版沒作用（#154）：打包漏複製語言字典檔，選 English 介面仍全中文；補齊打包並加缺檔檢查與打包後語言切換回歸測試，選 English／俄文整個介面（含偏好設定）立即切換、切回繁中還原；右上設定旁新增國旗語言切換鈕。詳見 [RELEASE-v12.10.13.md](RELEASE-v12.10.13.md) |
| **[v12.10.12](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.12)** | 本機模型設定改頁籤分類（目前狀態／AI 跑在哪裡／我的模型／推薦下載／搜尋下載／進階設定，推薦與搜尋分開）；推薦模型改 **gemma-4-E2B 優先**（移除舊 Qwen/Phi 推薦）；搜尋下載的輔助檔案改使用者自行勾選，系統只備註作用與建議（mmproj 視覺建議、MTP 優先加速、DFlash 備選，MTP 與 DFlash 二選一）；我的模型視覺與加速都顯示建議。詳見 [RELEASE-v12.10.12.md](RELEASE-v12.10.12.md) |
| **[v12.10.11](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.11)** | 翻譯俄文殘留修復：小模型照抄中文不再計入已取代，自動嚴格重送（站名音譯、不留中文），仍失敗未勾選標記；圖示 □ 亂碼清除不壓原圖示；時刻表單行列不擴寬、俄文寬度估算修正減少重疊。書籤原地左右拖曳變更層級（上下改順序、中間成子書籤）。詳見 [RELEASE-v12.10.11.md](RELEASE-v12.10.11.md) |
| [v12.10.10](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.10) | 軟體名稱改為 **屏東萬丹PDF編輯器（PWD-Editor）**：視窗標題、執行檔 `PWD-Editor.exe`、下載 ZIP 檔名同步更新；程式識別碼與使用者設定／已下載模型存放路徑不變，舊設定與模型不會消失；介面語言切換完整套用（繁中／英文／俄文立即生效）、預設檢視模式隨選即時套用、翻譯依目標語言篩選段落（選俄文也翻得動）。詳見 [RELEASE-v12.10.10.md](RELEASE-v12.10.10.md) |
| [v12.10.9](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.9)** | 本機模型翻譯修復（#138）：雲端 API 不再被本機參數弄壞、無輸出時取消真停、傳輸錯誤保留已翻段落；視覺/加速檔使用者自行挑選，載入失敗（含無輸出結束/逾時）自動退回不用加速/純文字啟動並明說；書籤一鍵全選/取消全選、AI 智能書籤深度改大綱/+1/+2/+3 子層。詳見 [RELEASE-v12.10.9.md](RELEASE-v12.10.9.md) |
| [v12.10.8](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.8) | 圖示/文字大小滑桿、介面多國語言（繁中/英文/俄文）；視覺/加速模型使用者自行挑選＋系統標註建議下載、電腦資訊只偵測一次、模型安靜運行不彈視窗；框選快照貼上不裁切、整頁快照修復、翻譯整份直接取代、圖片編輯器右側選單不遮蔽＋Ctrl+滾輪縮放。詳見 [RELEASE-v12.10.8.md](RELEASE-v12.10.8.md) |
| [v12.10.7](https://github.com/shane7538-boop/PingtungWanDan-PDF-Editor/releases/tag/v12.10.7) | 列印預覽滾輪換頁、縮小視窗不截斷、橫向不被自動旋轉蓋掉；翻譯取代存檔重開修復；AI 語言選單加入俄文；AI 智能書籤預覽可縮放；模型進度與狀態同步、淺色模式與格狀預覽。詳見 [RELEASE-v12.10.7.md](RELEASE-v12.10.7.md) |
| v12.10.6 | AI 智能書籤：讓 AI 讀整份文件自動製作書籤，先預覽勾選改名調層級再套用，預設附加、深度可選；AI 對話按停止真正中止請求＋對話歷史上限。詳見 [RELEASE-v12.10.6.md](RELEASE-v12.10.6.md) |
| v12.10.5 | 列印修正：視窗拉大預覽紙張跟著放大置中、左欄維持初始寬度不佔一半（縮小於初始才依比例縮）、列印成 PDF 不再 undefined 改直接存檔、「多頁」僅每張多頁模式啟用、「自定義」範圍僅自定義啟用、灰階預覽即時＋新增黑白列印。詳見 [RELEASE-v12.10.5.md](RELEASE-v12.10.5.md) |
| v12.10.4 | AI 模型狀態改頁籤（兩行）、偏好 AI 分組整理不裁切、書籤拖曳升降整棵移動、縮圖右鍵新增空白頁／插入圖片／PDF、建立空白檔、快照雲朵平滑。詳見 [RELEASE-v12.10.4.md](RELEASE-v12.10.4.md) |
| v12.10.3 | 貼上圖片現地調整大小、跨頁連續選字複製、AI 模型 mmproj＋dflash／MTP 輔助檔自動配對下載與加速啟動 |
| v12.10.2 | 全功能嚴肅測試修復：遮蔽存檔外洩攔截、粗體／圖章文字雙重繪製、模型下載取消崩潰 |
| v12.10.1 | 連續／分割檢視右邊選擇工具拖曳選字修正 |
| v12.10.0 | 書籤複選改層級、瀏覽四模式、標註框四邊調整與直線／折線引線、漫畫對話框樣式、編輯區貼上剪貼簿圖片文字、VRAM 正確偵測 |

> 下載 Tauri ZIP 後解壓即可使用，免安裝。執行檔未簽章，首次執行若出現 SmartScreen 警告，請點「更多資訊」→「仍要執行」。
> ⚠️ 請勿使用已撤回的 v12.9.0（無法開啟檔案）。

## 截圖

| 主介面 | 註解工具 |
| --- | --- |
| ![主介面：首頁工具列、縮圖窗格與文件](docs/screenshots/main.png) | ![註解分頁：螢光、便箋、圖章、標註](docs/screenshots/annotate.png) |
| **書籤與 AI 智能書籤** | **AI 面板** |
| ![書籤窗格：複選、全選、升降層與 AI 智能書籤](docs/screenshots/bookmarks.png) | ![AI 分頁：總結、翻譯、AI Agent 與本機模型](docs/screenshots/ai.png) |
| **偏好設定** | **列印預覽** |
| ![偏好設定：37 類設定隨選即時生效](docs/screenshots/preferences.png) | ![列印：印表機、頁面範圍、排布縮放與即時預覽](docs/screenshots/print.png) |
| **介面語言** | **英文介面** |
| ![偏好設定語言頁：繁體中文／英文／俄文](docs/screenshots/language.png) | ![切換英文後全介面立即變英文](docs/screenshots/english.png) |

## 功能概覽

| 分類 | 功能 |
| --- | --- |
| **檢視導覽** | 多分頁；單頁／單頁連續／雙頁／雙頁連續／分割檢視；縮圖、書籤（複選／一鍵全選、拖曳改順序與層級、AI 智能書籤）、註解、附件、搜尋、圖層窗格；滑鼠錨點縮放；所有模式皆可選字與編輯 |
| **編輯** | 原地文字編輯（舊字真正移除）、圖片插入／編輯／底層替換、向量形狀底層編輯、內容物件樹、編輯區直接貼上剪貼簿圖片與文字、貼上圖片現地拖曳調整大小、跨頁連續選字、框選／整頁快照貼上不裁切 |
| **註解** | 螢光／底線／刪除線、便箋、打字機、形狀、手繪、校對工具、圖章（29 種分類預覽）、標註（文字框＋引線，42 種樣式含漫畫對話框，直線／折線可選） |
| **表單** | 文字／勾選／下拉／清單／單選／按鈕／簽名／條碼／圖片欄位；格式、驗證、計算動作；自動辨識；CSV 批次填入；FDF／XFDF／CSV 資料交換 |
| **頁面組織** | 合併、分割、擷取、旋轉、裁切、浮水印、頁首頁尾／頁碼、書籤批次工具 |
| **轉換** | OCR（繁中＋英文，開源 Tesseract）、匯出 DOCX／XLSX／PPTX／HTML／文字／圖片、文件比對、條碼／QR、CAD 雙向轉換（DXF／DWG ↔ PDF） |
| **保護** | AES-256／AES-128 加密與權限、遮蔽（真移除，未套用存檔會警告攔截）、數位簽章、時間戳記、文件清理 |
| **AI** | 總結／翻譯／對話（OpenAI 相容 API、Ollama、內建 llama.cpp CPU＋GPU）；HuggingFace GGUF 模型搜尋／下載／續傳，依電腦規格推薦；視覺／加速輔助檔由使用者自行挑選、系統標註建議下載，電腦資訊只偵測一次；AI 智能書籤（大綱／+1／+2／+3 子層深度，先預覽再套用）；AI 上網搜尋附來源；AI Agent 操作 PDF 與翻譯取代原文 |
| **列印與其他** | 程式內列印（選印表機／雙面／頁面範圍／縮放／小冊子／即時預覽）、偏好設定中心（介面語言繁中／英文／俄文、圖示與文字大小滑桿、預設檢視模式即時套用）、動作編輯器與批次套用、工作階段復原、多文件搜尋、自訂快捷鍵 |

所有屬性隨選即時生效，不用按套用。功能逐項對照與誠實狀態見 [FEATURE_PARITY.md](FEATURE_PARITY.md) 與 [UI_PARITY.md](UI_PARITY.md)，使用說明見 [docs/使用說明.txt](docs/使用說明.txt)。

## 對齊現況

以 193 項功能對照表逐列重數計（v12.10.5）：**完成 129 · 部分完成 55 · 未完成 1 · 不做 5 · 無法等效 3**（完成率 67%，完成＋部分 95%）。
落差在深度與操作習慣，逐項限制都寫在對照表內，不放假按鈕、不灌水數字。

近期版本重點（完整紀錄見各版 `RELEASE-v*.md`）：

- **v12.10.7–v12.10.10** — 列印預覽修正、圖示大小與多國語言、模型自行挑選＋建議標註、書籤全選、AI 智能書籤大綱子層、語言／顯示模式／翻譯語種修復、改名屏東萬丹PDF編輯器（PWD-Editor）
- **v12.10.x** — 書籤複選、瀏覽四模式、標註漫畫樣式、貼上剪貼簿、全功能嚴肅測試修復
- **v12.9.x** — GPU 版 llama.cpp 內建、模型管理重新設計、快照整頁模式、圖章預覽卡片、屬性面板重新設計
- **v12.8.0** — 新 UI 設計系統層、AI 結果 4 頁籤、AI 整份文件相關段落檢索
- **v12.7.x** — 右鍵屬性逐功能隨選即時、文字背景色／邊框、AI 歷史依文件分開
- **v12.4–v12.6** — CAD DXF／DWG 雙向轉換、列印重新設計、AI Agent 操作 PDF 與翻譯取代原文
- **v12.0–v12.3** — 所有檢視模式可編輯、內建 llama.cpp server、Tauri 版支援全部功能、右鍵翻譯
- **v10–v11** — AI 分頁（LLM 總結／翻譯）、Tauri 遷移、完整圖片編輯器、HuggingFace 模型管理

## 架構

- **介面**：Tauri（Rust 後端）為主、Electron 為 fallback，共用 `src/renderer/` 前端；PDF 渲染用 pdfjs-dist，讀寫用 pdf-lib 系列
- **底層引擎**：Rust 核心（`src-tauri/core-lib/`）負責條碼、向量解析改寫、LLM 等深水區功能，選型說明見 [ENGINE.md](ENGINE.md)
- **離線**：不需登入、無遙測；只有使用者主動啟用的 LLM API 與 AI 上網搜尋會連網

## 開發

需求：Node.js 18+、npm。Rust 核心為選配（需 Rust 工具鏈）。

```bash
npm install                            # 安裝相依套件
npm run fixtures                       # 還原測試 fixture（npm test 會自動執行）
node scripts/download-assets.js        # 下載字型（未隨 repo 附帶）
node scripts/fetch-llama-server.js     # 取得內建 llama.cpp（repo 不含二進位）
npm start                              # 啟動 Electron 開發版
npm test                               # Node 核心測試
npm run test:ui                        # UI 模擬真實輸入測試（Linux 加 xvfb-run）
npm run build:win                      # 打包 Windows x64 ZIP
```

## 已知限制

- OCR 為開源 Tesseract，準確率不如商業授權引擎
- 段落跨欄／跨頁自動重排、XFA 表單：無等效實作（替代做法見對照表）
- 無虛擬印表機驅動（以「傳送到」整合、監看資料夾轉換替代）
- 無雲端協作；數位簽章為自簽憑證，非 CA 信任鏈
- PDF/A、PDF/X 為轉換加檢查清單，非官方驗證認證
- Windows 執行檔未簽章（SmartScreen 警告見上方下載說明）
- 寄送 Email 需手動拖入附件；3D 窗格只列清單、不即時渲染；拼字檢查僅英文

## 授權

MIT，見 [LICENSE](LICENSE)。第三方套件授權見 [NOTICE.md](NOTICE.md)。
字型 Noto Sans TC 採 SIL Open Font License 1.1，未隨 repo 附帶，clone 後請執行 `node scripts/download-assets.js`。

## 免責聲明

本專案為獨立開發的開源軟體，所有程式碼與圖示皆為原創。
介面版面與操作方式的設計，僅為相容性與使用者習慣考量（interoperability）。
本軟體以「現況」提供，不附任何擔保；重要文件請先備份再編輯。

---

<div align="center">

關鍵字：屏東萬丹PDF編輯器 · PWD-Editor · PingtungWanDan PDF Editor · 免費開源 PDF 編輯器 · free open-source PDF editor · 繁體中文 Traditional Chinese · Tauri · Rust · LLM · AI Agent · Windows · 離線 offline

</div>
