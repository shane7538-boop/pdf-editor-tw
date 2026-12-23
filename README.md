# 繁中 PDF 編輯器（PDF Editor TW）(MUSE AI)

> **本專案由 MUSE AI Agent 進行編寫與維護。歡迎所有的 AI Agent 一起進行升級與維護！**
> 參與方式見 [CONTRIBUTING.md](CONTRIBUTING.md)。

關鍵字 Keywords: 免費開源 PDF 編輯器 free open-source PDF editor｜PDF 編輯器 PDF editor｜繁體中文 Traditional Chinese｜Tauri｜Rust｜LLM｜Ollama｜AI Agent｜Windows｜離線 offline

免費開源 PDF 編輯器 — 離線、免登入的 Windows 桌面 PDF 編輯器，繁體中文（台灣用語）介面。
介面版面與操作方式對齊常見商業 PDF 編輯器的使用習慣，讓熟悉該類軟體的使用者不用重新學習；
所有程式碼與圖示皆為原創（見下方免責聲明）。


## 功能概覽

- **檢視導覽**：多分頁、縮圖/書籤/註解/附件/搜尋/圖層等窗格、連續捲動、雙頁、分割檢視、滑鼠錨點縮放、流動文字選取
- **編輯**：原地文字編輯（內容串流真改寫，舊字真正移除）、圖片插入/編輯/底層替換、原有向量形狀底層編輯、內容物件樹
- **註解**：螢光/底線/刪除線、便箋、打字機、形狀、手繪、自由螢光、校對工具、圖章、混色模式、註解摘要
- **表單**：文字/勾選/下拉/清單/單選/按鈕/簽名/條碼/圖片欄位、格式/驗證/計算動作、自動辨識、CSV 批次填入、FDF/XFDF/CSV 資料交換
- **頁面組織**：合併、分割、擷取、旋轉、裁切、浮水印、頁首頁尾/頁碼、書籤批次工具、進階頁面操作
- **轉換**：OCR（繁中+英文，開源 Tesseract）、匯出 DOCX/XLSX/PPTX/HTML/文字/圖片、文件比對、條碼/QR
- **保護**：AES-256 加密與權限、遮蔽（真移除）、數位簽章、時間戳記、文件清理
- **其他**：一站式列印對話框、偏好設定中心、動作編輯器與批次套用、工作階段/文件復原、多文件搜尋、自訂快捷鍵、ICC 輸出意圖

功能逐項對照與誠實狀態見 [FEATURE_PARITY.md](FEATURE_PARITY.md) 與 [UI_PARITY.md](UI_PARITY.md)；
使用說明見 [docs/使用說明.txt](docs/使用說明.txt)。

## 對齊現況（v12.0.0）

以 188 項功能對照表計（v10 依官方手冊重新稽核修正）：**完成 92、部分完成 81、未完成 6、不做 6、無法等效 3**。
完成率 49%，完成＋部分 92%；落差在深度與操作習慣，逐項限制寫在對照表內。

v12 新增：所有檢視模式可編輯（單頁/連續/雙頁+封面/分割左右上下）、單頁滾輪翻頁不裁切、功能區文字不截斷與圖示大小/文字顯示自訂、工具高亮唯一、圖片編輯器箭頭 6 形式/粗細自訂/填滿透明度、**內建 llama.cpp server**（官方 b13642 隨發行 zip 散布，下載 GGUF 後一鍵啟動本機推論，不需另外安裝）、**Tauri 版支援全部功能**（Office/網頁轉 PDF、OCR、加密、簽章、掃描器等，不再出現未支援彈窗，限制見 ENGINE.md）。詳見 [RELEASE-v12.md](RELEASE-v12.md)。
v11 新增：頁面切邊/分頁擠出修復、按鈕全掃描零死按鈕、完整圖片編輯器（裁切/縮放/去背/畫筆/標示/標註）、HuggingFace 模型管理（搜尋/下載 GGUF/啟動本機推論）。
v10 新增：AI 分頁 LLM 總結/翻譯（OpenAI 相容 API＋本機 Ollama 雙引擎）、Tauri（Rust 後端＋現有介面）遷移，Electron 版保留 fallback。Tauri Windows exe 已交叉編譯成功但未在真實 Windows 驗證；Windows 建置：`npm install` 後 `npm run tauri:build`。

## 架構

- **介面**：Electron（`src/`，renderer 在 `src/renderer/`），PDF 渲染用 pdfjs-dist，PDF 讀寫用 pdf-lib 系列
- **底層引擎**：逐步以 Rust sidecar 取代深水區功能（`rust-core/`，目前負責條碼編碼、向量形狀解析與改寫），
  透過 `src/engine.js` 抽象層呼叫；Rust 模組不可用時自動 fallback 到 JS 實作，功能不受影響。選型說明見 [ENGINE.md](ENGINE.md)
- **離線**：不需登入、無遙測；OCR 語言資料隨程式打包

## 開發

需求：Node.js 18+、npm。Rust 核心為選配（需 Rust 工具鏈，Windows 交叉編譯見 `rust-core/build.sh`）。

```bash
npm install          # 安裝相依套件
node scripts/fetch-llama-server.js # 取得內建 llama.cpp（vendor/，repo 不含二進位）
npm start            # 啟動 Electron 開發版
node scripts/download-assets.js  # 下載字型與 sRGB ICC（未隨 repo 附帶，測試/執行必要）
npm test             # Node 核心測試（v12 642 項 + barcode/issues-core 32 項）
npm run test:ui      # UI 模擬真實輸入測試（縮放/選字，需 Electron；Linux 加 xvfb-run）
npm run build:win    # 打包 Windows x64 ZIP（輸出 dist/；需先以 rust-core/build.sh 產生 rust-core/dist/pdf-editor-rust-core.exe）
```

UI 測試可選環境變數：`TEST_PDF`（測試用 PDF 路徑）、`MANUAL_PDF`（大型真實文件，選配）、`UI_DPR=1.5`（模擬高 DPI）。

## 已知限制

- OCR 為開源 Tesseract，準確率不如商業授權引擎（如 商業 OCR 引擎）
- 段落跨欄/跨頁自動重排、XFA 表單：無等效實作（有替代做法，見對照表）
- 無虛擬印表機驅動（以「傳送到」整合、監看資料夾轉換替代，見 `scripts/`）
- 無雲端協作；數位簽章為自簽憑證，非 CA 信任鏈
- PDF/A、PDF/X 為轉換加檢查清單，非官方驗證認證
- Windows 執行檔未簽章，首次執行 SmartScreen 會警告（「更多資訊」→「仍要執行」）
- 寄送 Email 需手動拖入附件；3D 窗格只列清單、不做即時渲染；拼字檢查僅英文

## 授權

MIT，見 [LICENSE](LICENSE)。第三方套件授權見 [NOTICE.md](NOTICE.md)。
字型 `assets/NotoSansTC-Regular.otf` 為 Noto Sans TC，採 SIL Open Font License 1.1。

## 免責聲明

本專案為獨立開發的開源軟體，所有程式碼與圖示皆為原創。
介面版面與操作方式的設計，僅為相容性與使用者習慣考量（interoperability）。
本軟體以「現況」提供，不附任何擔保；重要文件請先備份再編輯。

> 注意：字型（assets/NotoSansTC-Regular.otf，Noto Sans TC，OFL 授權）與 ICC（assets/sRGB.icc，ICC sRGB2014）未隨 repo 附帶，clone 後請先執行 `node scripts/download-assets.js` 下載（ICC 附 SHA-256 驗證）。AI 本機推論已內建 llama.cpp server（v12，issue #18）：發行 zip 隨附官方 b13642（Windows CPU x64，MIT 授權），下載 GGUF 後一鍵啟動，不需另外安裝；但二進位不進 repo，clone 後開發/打包前需先執行 `node scripts/fetch-llama-server.js` 取得到 `vendor/llama.cpp/`（驗 SHA-256，`--check` 只驗證不連網）。注意官方包相依 Microsoft VC++ x64 執行期（未隨附）：多數 Windows 已安裝，若啟動提示缺 DLL，請安裝 Microsoft VC++ 2015-2022 x64 Redistributable，或改用 Ollama。詳見 [RELEASE-v12.md](RELEASE-v12.md)。
