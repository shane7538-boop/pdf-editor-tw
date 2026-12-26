//! Tauri commands：原 Electron main/IPC 的等效實作 + LLM + Rust 核心。
//! 前端經 src/renderer/bridge.js 對映 window.api 介面，操作方式不變。
//! v12 全功能支援：Office/網頁轉 PDF、OCR、簽章驗證、TSA、掃描器、
//! 監看資料夾（list_dir 輪詢）皆有 Rust command 或前端等效實作
//! （加密/簽章/OCR WASM 在 bridge.js），全部功能可用。

/// 安靜運行，不彈 CMD 視窗（CREATE_NO_WINDOW）
fn no_window_command(prog: &str) -> std::process::Command {
    let mut c = std::process::Command::new(prog);
    #[cfg(windows)]
    { use std::os::windows::process::CommandExt; c.creation_flags(0x0800_0000); }
    c
}

use base64::{engine::general_purpose::STANDARD, Engine as _};
use pdf_editor_core_lib::{llm, models, ocr, office, ops, protect, scanner, util, web};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

/// 原 rust-core sidecar 協定（條碼/向量解析/向量改寫/運算子計數），
/// 直接呼叫 core-lib，不再需要 sidecar exe。
#[tauri::command]
pub fn rust_engine(req: Value) -> Value {
    let line = req.to_string();
    serde_json::from_str(&ops::handle(&line))
        .unwrap_or_else(|_| json!({ "error": "rust core 回應解析失敗" }))
}

/// #28 進行中的 LLM 請求取消旗標：request_id -> 旗標。
/// 前端按「停止生成」經 llm_chat_cancel 設旗標，串流迴圈檢查後
/// 關閉 HTTP 連線，後端停止生成（與 Electron AbortController 等效）。
fn llm_cancel_flags() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static FLAGS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    FLAGS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// LLM chat（兩引擎，串流 delta 經 Channel 回前端）。
/// 金鑰只在 config 內傳到本機後端並放進 Authorization 標頭，不寫 log。
/// 使用者停止生成回 {aborted:true}（不 throw），前端與一般失敗區分。
#[tauri::command]
pub async fn llm_chat(
    config: Value,
    messages: Value,
    on_delta: Channel<String>,
    request_id: Option<String>,
) -> Result<Value, String> {
    let cfg = llm::normalize_config(&config);
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(id) = &request_id {
        if let Ok(mut map) = llm_cancel_flags().lock() {
            map.insert(id.clone(), cancel.clone());
        }
    }
    let cancel_for_task = cancel.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        llm::chat_cancellable(
            &cfg,
            &messages,
            Duration::from_secs(300),
            // move：chat_cancellable 的回呼跑在 worker thread，須 'static
            move |delta| {
                let _ = on_delta.send(delta.to_string());
            },
            cancel_for_task,
        )
    })
    .await
    .map_err(|e| format!("LLM 工作執行失敗：{}", e));
    if let Some(id) = &request_id {
        if let Ok(mut map) = llm_cancel_flags().lock() {
            if map
                .get(id)
                .map(|f| Arc::ptr_eq(f, &cancel))
                .unwrap_or(false)
            {
                map.remove(id);
            }
        }
    }
    match result? {
        Ok(text) => Ok(json!({ "text": text, "backend": "rust" })),
        Err(e) if e == llm::CHAT_ABORTED => {
            Ok(json!({ "text": "", "backend": "rust", "aborted": true }))
        }
        Err(e) => Err(e),
    }
}

/// #28 停止生成：設取消旗標，回是否找到進行中的請求。
#[tauri::command]
pub fn llm_chat_cancel(request_id: String) -> bool {
    if let Ok(map) = llm_cancel_flags().lock() {
        if let Some(flag) = map.get(&request_id) {
            flag.store(true, Ordering::SeqCst);
            return true;
        }
    }
    false
}

#[tauri::command]
pub async fn llm_test(config: Value) -> Result<Value, String> {
    let cfg = llm::normalize_config(&config);
    let reply = tauri::async_runtime::spawn_blocking(move || llm::test_connection(&cfg))
        .await
        .map_err(|e| format!("LLM 工作執行失敗：{}", e))??;
    Ok(json!({ "ok": true, "reply": reply, "backend": "rust" }))
}

fn file_json(path: &Path) -> Result<Value, String> {
    let bytes = std::fs::read(path)
        .map_err(|e| format!("讀取檔案失敗（{}）：{}", path.display(), e))?;
    Ok(json!({
        "name": path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        "path": path.to_string_lossy(),
        "base64": STANDARD.encode(&bytes),
    }))
}

#[tauri::command]
pub fn read_file_base64(path: String) -> Result<Value, String> {
    file_json(Path::new(&path))
}

#[tauri::command]
pub fn write_file_base64(path: String, base64: String) -> Result<String, String> {
    let bytes = STANDARD
        .decode(&base64)
        .map_err(|e| format!("檔案內容解碼失敗：{}", e))?;
    if let Some(parent) = Path::new(&path).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("建立資料夾失敗（{}）：{}", parent.display(), e))?;
        }
    }
    std::fs::write(&path, &bytes)
        .map_err(|e| format!("寫入檔案失敗（{}）：{}", path, e))?;
    Ok(path)
}

/// 原地覆寫儲存：先備份 .bak，再寫暫存檔後 rename 取代（與 Electron 版同行為）。
#[tauri::command]
pub fn save_overwrite(
    path: String,
    base64: String,
    make_backup: bool,
) -> Result<Value, String> {
    if !path.to_lowercase().ends_with(".pdf") {
        return Err("原地覆寫只支援既有 PDF 路徑".into());
    }
    let target = Path::new(&path);
    if !target.exists() {
        return Err(format!("原檔案不存在：{}", path));
    }
    let backup = if make_backup {
        let bak = format!("{}.bak", path);
        std::fs::copy(target, &bak).map_err(|e| format!("備份失敗：{}", e))?;
        Some(bak)
    } else {
        None
    };
    let bytes = STANDARD
        .decode(&base64)
        .map_err(|e| format!("檔案內容解碼失敗：{}", e))?;
    let tmp = format!(
        "{}.tmp-{}",
        path,
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    std::fs::write(&tmp, &bytes).map_err(|e| format!("寫入暫存檔失敗：{}", e))?;
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("取代原檔案失敗：{}", e));
    }
    Ok(json!({ "path": path, "backup": backup }))
}

fn store_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("取得設定目錄失敗：{}", e))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("建立設定目錄失敗：{}", e))?;
    Ok(dir.join("pdf-editor-tw-store.json"))
}

#[tauri::command]
pub fn store_get(app: tauri::AppHandle) -> Value {
    let path = match store_path(&app) {
        Ok(p) => p,
        Err(_) => return json!({}),
    };
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}))
}

#[tauri::command]
pub fn store_set(app: tauri::AppHandle, data: Value) -> Result<Value, String> {
    let path = store_path(&app)?;
    let mut merged = store_get(app);
    if let (Some(dst), Some(src)) = (merged.as_object_mut(), data.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    let text = serde_json::to_string_pretty(&merged).map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("寫入設定檔失敗：{}", e))?;
    Ok(merged)
}

#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// 讀取打包資源（字型/ICC）；前端 bridge 會先 fetch dist 內 assets，
/// 此 command 為備援路徑。
#[tauri::command]
pub fn read_asset_base64(app: tauri::AppHandle, name: String) -> Result<Value, String> {
    let safe = Path::new(&name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("assets").join(&safe));
        candidates.push(res.join(&safe));
    }
    candidates.push(PathBuf::from("assets").join(&safe));
    candidates.push(PathBuf::from("../assets").join(&safe));
    for cand in &candidates {
        if cand.exists() {
            let bytes = std::fs::read(cand)
                .map_err(|e| format!("讀取資源失敗（{}）：{}", cand.display(), e))?;
            return Ok(json!({ "name": safe, "base64": STANDARD.encode(&bytes) }));
        }
    }
    Err(format!("找不到資源檔：{}", safe))
}

#[tauri::command]
pub async fn http_get_json(url: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || llm::http_get_json(&url))
        .await
        .map_err(|e| format!("連線工作失敗：{}", e))?
}

/// AI 上網搜尋（#63）
#[tauri::command]
pub async fn web_search(
    query: String,
    api_url: Option<String>,
    api_key: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        llm::web_search(&query, api_url.as_deref().unwrap_or(""),
            api_key.as_deref().unwrap_or(""))
    })
    .await
    .map_err(|e| format!("搜尋工作失敗：{}", e))?
}

/// TSA 時間戳記（RFC 3161）：Rust 組請求、解析回應（core-lib protect）。
#[tauri::command]
pub async fn tsa_request(url: String, hash_hex: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || protect::request_timestamp(&url, &hash_hex))
        .await
        .map_err(|e| format!("TSA 工作失敗：{}", e))?
}

/// Office 轉 PDF：系統 LibreOffice headless 優先，無則內建解析回 blocks
/// 由前端排版（core-lib office，品質限制見其 note 欄位）。
#[tauri::command]
pub async fn office_to_pdf(name: String, base64: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = util::base64_decode(&base64)
            .map_err(|e| format!("檔案內容解碼失敗：{}", e))?;
        office::office_to_pdf(&name, &bytes)
    })
    .await
    .map_err(|e| format!("Office 轉換工作失敗：{}", e))?
}

/// 網頁 / HTML 轉 PDF：系統瀏覽器 headless 列印優先，無則內建解析 blocks。
#[tauri::command]
pub async fn web_to_pdf(url: Option<String>, html: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        web::web_to_pdf(url.as_deref(), html.as_deref())
    })
    .await
    .map_err(|e| format!("網頁轉換工作失敗：{}", e))?
}

/// OCR 狀態：系統 Tesseract CLI 是否可用（含語言）；不可用時前端走內建 WASM。
#[tauri::command]
pub async fn ocr_status() -> Value {
    tauri::async_runtime::spawn_blocking(ocr::ocr_status)
        .await
        .unwrap_or_else(|_| json!({ "cli": false, "langs": [] }))
}

#[tauri::command]
pub async fn ocr_recognize_cli(base64: String, mime: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = util::base64_decode(&base64)
            .map_err(|e| format!("圖片內容解碼失敗：{}", e))?;
        ocr::recognize_cli(&bytes, &mime)
    })
    .await
    .map_err(|e| format!("OCR 工作失敗：{}", e))?
}

/// 簽章驗證：ByteRange 摘要與 PKCS#7 messageDigest 比對（core-lib protect）。
#[tauri::command]
pub async fn verify_signatures(base64: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = util::base64_decode(&base64)
            .map_err(|e| format!("檔案內容解碼失敗：{}", e))?;
        Ok(protect::verify_signatures(&bytes))
    })
    .await
    .map_err(|e| format!("簽章驗證工作失敗：{}", e))?
}

/// 掃描器（Windows WIA）；找不到裝置回操作指引與替代流程。
#[tauri::command]
pub async fn scanner_list() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(scanner::list_scanners)
        .await
        .map_err(|e| format!("掃描器列舉工作失敗：{}", e))?
}

#[tauri::command]
pub async fn scanner_scan(opts: Value) -> Result<Value, String> {
    let device_id = opts
        .get("deviceId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let dpi = opts.get("dpi").and_then(|v| v.as_u64());
    tauri::async_runtime::spawn_blocking(move || scanner::scan_page(&device_id, dpi))
        .await
        .map_err(|e| format!("掃描工作失敗：{}", e))?
}

/// 目錄列表（監看資料夾前端輪詢用）。
#[tauri::command]
pub fn list_dir(path: String) -> Result<Value, String> {
    util::list_dir(&path)
}

/// 命令列 --open 檔案 --page N，或直接傳入 .pdf 路徑（檔案關聯）。
#[tauri::command]
pub fn pending_open() -> Option<Value> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut target: Option<String> = None;
    let mut page: u64 = 1;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--open" if i + 1 < args.len() => {
                target = Some(args[i + 1].clone());
                i += 1;
            }
            "--page" if i + 1 < args.len() => {
                page = args[i + 1].parse().unwrap_or(1);
                i += 1;
            }
            a if a.to_lowercase().ends_with(".pdf") && target.is_none() => {
                target = Some(a.to_string());
            }
            _ => {}
        }
        i += 1;
    }
    let path = target?;
    if !Path::new(&path).exists() {
        return None;
    }
    let mut v = file_json(Path::new(&path)).ok()?;
    v["page"] = json!(page);
    Some(v)
}

fn temp_file(name: &str, base64: &str) -> Result<PathBuf, String> {
    let bytes = STANDARD
        .decode(base64)
        .map_err(|e| format!("檔案內容解碼失敗：{}", e))?;
    let dir = std::env::temp_dir().join("pdf-editor-tw");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建立暫存目錄失敗：{}", e))?;
    let safe: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    let path = dir.join(safe);
    std::fs::write(&path, &bytes).map_err(|e| format!("寫入暫存檔失敗：{}", e))?;
    Ok(path)
}

/// 系統印表機清單（#58）：Windows 用 PowerShell Win32_Printer，
/// 其他平台用 lpstat。回傳 [{name, displayName, isDefault, status}]。
#[tauri::command]
pub fn list_printers() -> Result<Value, String> {
    #[cfg(target_os = "windows")]
    {
        let out = no_window_command("powershell")
            .args(["-NoProfile", "-Command",
                "Get-CimInstance Win32_Printer | ForEach-Object { \"$($_.Name)|$($_.Default)|$($_.PrinterStatus)\" }"])
            .output()
            .map_err(|e| format!("列印表機失敗：{}", e))?;
        let text = String::from_utf8_lossy(&out.stdout);
        let mut list = Vec::new();
        for line in text.lines() {
            let parts: Vec<&str> = line.trim().split('|').collect();
            if parts.is_empty() || parts[0].is_empty() { continue; }
            list.push(json!({
                "name": parts[0], "displayName": parts[0],
                "isDefault": parts.get(1).map(|v| *v == "True").unwrap_or(false),
                "status": parts.get(2).cloned().unwrap_or("")
            }));
        }
        return Ok(json!(list));
    }
    #[cfg(not(target_os = "windows"))]
    {
        let out = std::process::Command::new("lpstat")
            .args(["-e"])
            .output()
            .map_err(|e| format!("列印表機失敗：{}", e))?;
        let text = String::from_utf8_lossy(&out.stdout);
        let list: Vec<Value> = text.lines().map(|l| l.trim()).filter(|l| !l.is_empty())
            .map(|n| json!({ "name": n, "displayName": n, "isDefault": false, "status": "" }))
            .collect();
        Ok(json!(list))
    }
}

fn print_log(msg: &str) {
    let dir = std::env::temp_dir().join("pdf-editor-tw");
    let _ = std::fs::create_dir_all(&dir);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    use std::io::Write as _;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true)
        .open(dir.join("print.log")) {
        let _ = writeln!(f, "[{}] {}", ts, msg);
    }
}
fn ps_quote(v: &str) -> String { format!("'{}'", v.replace('\'', "''")) }

/// 圖像直印（#58 修正）：前端把每張紙渲染成 PNG，Windows 以
/// System.Drawing.Printing 直接送指定印表機，不依賴預設 PDF 程式
/// 的 PrintTo 動詞（舊路徑在未註冊 printto 的機器上靜默無動作，
/// 且 PowerShell 非終止錯誤 exit 0 把失敗吞掉）。
#[tauri::command]
pub fn print_images(
    images: Vec<String>,
    printer: Option<String>,
    copies: Option<u32>,
    duplex: Option<String>,
    landscape: Option<bool>,
) -> Result<String, String> {
    if images.is_empty() { return Err("沒有可列印的頁面圖像".into()); }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let mut paths = Vec::new();
    for (i, b64) in images.iter().enumerate() {
        let raw = b64.rsplit(',').next().unwrap_or(b64);
        paths.push(temp_file(&format!("print-{}-{}.png", stamp, i), raw)?);
    }
    #[cfg(target_os = "windows")]
    {
        let printer_name = printer.clone().unwrap_or_default();
        let files = paths.iter().map(|p| ps_quote(&p.to_string_lossy()))
            .collect::<Vec<_>>().join(",");
        let duplex_ps = match duplex.as_deref() {
            Some("long") => "Vertical", Some("short") => "Horizontal", _ => "Simplex",
        };
        let script = format!(r#"
$ErrorActionPreference = 'Stop'
try {{
  Add-Type -AssemblyName System.Drawing
  $files = @({files})
  $doc = New-Object System.Drawing.Printing.PrintDocument
  $doc.DocumentName = 'PDF-Editor-TW'
  $printer = {printer}
  if ($printer) {{
    if ([System.Drawing.Printing.PrinterSettings]::InstalledPrinters -notcontains $printer) {{
      throw "找不到印表機「$printer」，已安裝：$([System.Drawing.Printing.PrinterSettings]::InstalledPrinters -join ', ')"
    }}
    $doc.PrinterSettings.PrinterName = $printer
  }}
  if (-not $doc.PrinterSettings.IsValid) {{ throw "印表機設定無效：$($doc.PrinterSettings.PrinterName)" }}
  $doc.PrinterSettings.Copies = {copies}
  if ($doc.PrinterSettings.CanDuplex) {{
    $doc.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::{duplex}
  }}
  $doc.DefaultPageSettings.Landscape = ${landscape}
  $script:idx = 0
  $doc.add_PrintPage({{
    param($sender, $e)
    $img = [System.Drawing.Image]::FromFile($files[$script:idx])
    try {{
      $b = $e.PageBounds
      $scale = [Math]::Min($b.Width / $img.Width, $b.Height / $img.Height)
      $w = $img.Width * $scale; $h = $img.Height * $scale
      $x = $b.X + ($b.Width - $w) / 2; $y = $b.Y + ($b.Height - $h) / 2
      $e.Graphics.DrawImage($img, $x, $y, $w, $h)
    }} finally {{ $img.Dispose() }}
    $script:idx++
    $e.HasMorePages = ($script:idx -lt $files.Count)
  }})
  $doc.Print()
  Write-Output "PRINTED $($files.Count) page(s) to $($doc.PrinterSettings.PrinterName)"
}} catch {{
  Write-Error $_.Exception.Message
  exit 1
}}
"#, files = files, printer = ps_quote(&printer_name),
            copies = copies.unwrap_or(1).clamp(1, 99), duplex = duplex_ps,
            landscape = if landscape.unwrap_or(false) { "true" } else { "false" });
        let script_path = temp_file(&format!("print-{}.ps1", stamp),
            &STANDARD.encode(script.as_bytes()))?;
        let out = no_window_command("powershell")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                   &script_path.to_string_lossy()])
            .output()
            .map_err(|e| { print_log(&format!("powershell 啟動失敗: {}", e));
                           format!("送印失敗（無法啟動列印程序）：{}", e) })?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        print_log(&format!("print_images printer={:?} pages={} status={} stdout={} stderr={}",
            printer_name, paths.len(), out.status, stdout, stderr));
        if !out.status.success() || !stdout.contains("PRINTED") {
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            return Err(format!("送印失敗：{}（記錄：%TEMP%\\pdf-editor-tw\\print.log）",
                if detail.is_empty() { "列印程序無回應".into() } else { detail }));
        }
        return Ok(stdout);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (printer, copies, duplex, landscape);
        print_log(&format!("print_images 非 Windows，{} 張圖像未送印", paths.len()));
        Err("此平台不支援圖像直印，請改用 PDF 送印".into())
    }
}

/// 列印（#58）：PDF 路徑備援。PrintTo 錯誤必須浮現：
/// $ErrorActionPreference='Stop' + 擷取輸出，含空白的印表機名加引號。
#[tauri::command]
pub fn print_pdf(
    app: tauri::AppHandle,
    base64: String,
    printer: Option<String>,
    copies: Option<u32>,
    duplex: Option<String>,
) -> Result<String, String> {
    let _ = (copies, duplex);
    let name = format!(
        "pdf-editor-tw-print-{}.pdf",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    );
    let path = temp_file(&name, &base64)?;
    #[cfg(target_os = "windows")]
    if let Some(printer_name) = printer.as_deref().filter(|p| !p.is_empty()) {
        let script = format!(
            "$ErrorActionPreference='Stop'; try {{ Start-Process -FilePath {} -Verb PrintTo -ArgumentList {} -ErrorAction Stop; 'PRINTED' }} catch {{ Write-Error $_.Exception.Message; exit 1 }}",
            ps_quote(&path.to_string_lossy()),
            ps_quote(&format!("\"{}\"", printer_name)));
        let out = no_window_command("powershell")
            .args(["-NoProfile", "-Command", &script])
            .output()
            .map_err(|e| format!("送印失敗：{}", e))?;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        print_log(&format!("print_pdf PrintTo printer={:?} status={} stdout={} stderr={}",
            printer_name, out.status, stdout, stderr));
        if !out.status.success() || !stdout.contains("PRINTED") {
            return Err(format!("送印到「{}」失敗：{}（預設 PDF 程式可能不支援 PrintTo，請改用圖像列印）",
                printer_name, if stderr.is_empty() { stdout } else { stderr }));
        }
        return Ok(format!("已送印到 {}", printer_name));
    }
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| format!("開啟列印檔案失敗：{}", e))?;
    Ok(path.to_string_lossy().into_owned())
}

/// 寄送 Email：附件寫暫存檔、開啟 mailto、顯示附件所在資料夾
/// （mailto 無法自動夾帶附件，與 Electron 版同限制）。
#[tauri::command]
pub fn email_document(
    app: tauri::AppHandle,
    name: String,
    base64: String,
    mailto: Option<String>,
) -> Result<String, String> {
    let file_name = if name.to_lowercase().ends_with(".pdf") {
        name
    } else {
        format!("{}.pdf", name)
    };
    let path = temp_file(&file_name, &base64)?;
    if let Some(url) = mailto {
        let _ = app.opener().open_url(url, None::<&str>);
    }
    if let Some(dir) = path.parent() {
        let _ = app
            .opener()
            .open_path(dir.to_string_lossy().into_owned(), None::<&str>);
    }
    Ok(path.to_string_lossy().into_owned())
}

/// 開啟指定資料夾（llama.cpp 存放位置等）：只開資料夾，
/// 傳入檔案時開其所在資料夾，絕不執行檔案。
#[tauri::command]
pub fn open_folder(app: tauri::AppHandle, target: String) -> Result<String, String> {
    let t = PathBuf::from(target.trim());
    if target.trim().is_empty() || !t.exists() {
        return Err(format!("資料夾不存在：{}", target));
    }
    let dir = if t.is_dir() {
        t
    } else {
        t.parent().map(|p| p.to_path_buf())
            .ok_or_else(|| "找不到所在資料夾".to_string())?
    };
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| format!("開啟資料夾失敗：{}", e))?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn open_app_folder(app: tauri::AppHandle) -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| format!("開啟程式資料夾失敗：{}", e))?;
    Ok(dir.to_string_lossy().into_owned())
}

/* ---------- v11 本機模型管理器（HuggingFace / llama-server / Ollama） ----------
   邏輯在 core-lib models 模組，與 Electron 版 src/model-manager.js 同規格。
   HF token 由前端偏好設定傳入，只放 Authorization 標頭，不寫 log。
   模型資料夾預設 app data/models，可由偏好設定 modelDir 改路徑（opts.dir）。 */

/// v12 內建 llama-server 目錄：打包後在 resource_dir/llama.cpp
/// （tauri.conf.json bundle.resources），開發期找 vendor/llama.cpp。
fn bundled_llama_dir(app: &tauri::AppHandle) -> String {
    if let Ok(res) = app.path().resource_dir() {
        let cand = res.join("llama.cpp");
        if cand.join("llama-server.exe").exists() {
            return cand.to_string_lossy().into_owned();
        }
    }
    for cand in [
        "vendor/llama.cpp",
        "../vendor/llama.cpp",
        "../../vendor/llama.cpp",
    ] {
        let p = Path::new(cand);
        if p.join("llama-server.exe").exists() {
            if let Ok(abs) = p.canonicalize() {
                return abs.to_string_lossy().into_owned();
            }
            return cand.to_string();
        }
    }
    // 找不到也回打包路徑，讓後端偵測誠實回未找到（走一鍵下載備援）
    app.path()
        .resource_dir()
        .map(|res| res.join("llama.cpp").to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn model_dir_of(app: &tauri::AppHandle, opts: &Value) -> Result<PathBuf, String> {
    let dir = opts
        .get("dir")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .map(Ok)
        .unwrap_or_else(|| {
            app.path()
                .app_data_dir()
                .map(|d| d.join("models"))
                .map_err(|e| format!("取得設定目錄失敗：{}", e))
        })?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("建立模型資料夾失敗：{}", e))?;
    Ok(dir)
}

#[tauri::command]
pub async fn hf_search(opts: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || models::hf_search(&opts))
        .await
        .map_err(|e| format!("模型搜尋工作失敗：{}", e))?
}

#[tauri::command]
pub async fn hf_files(opts: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || models::hf_files(&opts))
        .await
        .map_err(|e| format!("模型檔案查詢工作失敗：{}", e))?
}

/// 下載進度經 Channel 回前端（與 Electron model-download-progress 同格式）。
#[tauri::command]
pub async fn model_download(
    app: tauri::AppHandle,
    mut opts: Value,
    on_progress: Channel<Value>,
) -> Result<Value, String> {
    let dir = model_dir_of(&app, &opts)?;
    opts["dir"] = json!(dir.to_string_lossy());
    tauri::async_runtime::spawn_blocking(move || {
        models::download_model(&opts, |p| {
            let _ = on_progress.send(p);
        })
    })
    .await
    .map_err(|e| format!("模型下載工作失敗：{}", e))?
}

#[tauri::command]
pub fn model_cancel(id: String) -> bool {
    models::cancel_download(&id)
}

#[tauri::command]
pub fn model_list(app: tauri::AppHandle, opts: Value) -> Result<Value, String> {
    let dir = model_dir_of(&app, &opts)?;
    Ok(json!({
        "dir": dir.to_string_lossy(),
        "models": models::list_local_models(&dir),
        "recommended": models::recommended_json(),
    }))
}

/// 啟動推論（llama-server / Ollama）；Ollama pull 進度經 Channel 回前端。
/// 回傳含 llmPrefs，前端寫入偏好設定後總結/翻譯直接可用。
#[tauri::command]
pub async fn model_start(
    app: tauri::AppHandle,
    mut opts: Value,
    on_progress: Channel<Value>,
) -> Result<Value, String> {
    let dir = model_dir_of(&app, &opts)?;
    opts["dir"] = json!(dir.to_string_lossy());
    opts["bundledDir"] = json!(bundled_llama_dir(&app));
    tauri::async_runtime::spawn_blocking(move || {
        models::start_inference(&opts, |p| {
            let _ = on_progress.send(p);
        })
    })
    .await
    .map_err(|e| format!("推論啟動工作失敗：{}", e))?
}

#[tauri::command]
pub async fn model_stop() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(models::stop_inference)
        .await
        .map_err(|e| format!("推論停止工作失敗：{}", e))
}

#[tauri::command]
pub fn model_delete(app: tauri::AppHandle, opts: Value) -> Result<Value, String> {
    let dir = model_dir_of(&app, &opts)?;
    let path = opts.get("path").and_then(|v| v.as_str())
        .ok_or("缺少模型路徑")?;
    let target = PathBuf::from(path);
    let canon_dir = dir.canonicalize().map_err(|e| e.to_string())?;
    let canon = target.canonicalize().map_err(|e| format!("模型檔案不存在：{}", e))?;
    if !canon.starts_with(&canon_dir) { return Err("拒絕刪除模型資料夾外的檔案".into()); }
    let _ = models::stop_inference();
    let mut deleted = Vec::new();
    let parent = canon.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    // 主模型 + 同資料夾 mmproj + .part + sidecar
    if let Ok(rd) = std::fs::read_dir(&parent) {
        for e in rd.flatten() {
            let p = e.path(); let n = p.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
            if p == canon || (n.contains("mmproj") || n.contains("dflash") || n.starts_with("mtp-") || n.starts_with("mtp_")) || n.ends_with(".part") || n == ".model.json" {
                if std::fs::remove_file(&p).is_ok() { deleted.push(p.to_string_lossy().into_owned()); }
            }
        }
    }
    if deleted.is_empty() { return Err("刪除失敗（檔案可能被占用）".into()); }
    Ok(json!({ "deleted": deleted }))
}

#[tauri::command]
pub async fn model_status(app: tauri::AppHandle, mut opts: Value) -> Result<Value, String> {
    let dir = model_dir_of(&app, &opts)?;
    opts["dir"] = json!(dir.to_string_lossy());
    opts["bundledDir"] = json!(bundled_llama_dir(&app));
    let mut status = tauri::async_runtime::spawn_blocking(move || models::full_status(&opts))
        .await
        .map_err(|e| format!("模型狀態查詢工作失敗：{}", e))?;
    status["dir"] = json!(dir.to_string_lossy());
    Ok(status)
}

/// v11.1：一鍵下載 llama-server（官方固定版、驗 SHA-256、自動設定路徑）；
/// 進度經 Channel 回前端（kind:"llama-runtime"）。
#[tauri::command]
pub async fn model_runtime_install(
    app: tauri::AppHandle,
    mut opts: Value,
    on_progress: Channel<Value>,
) -> Result<Value, String> {
    let dir = model_dir_of(&app, &opts)?;
    opts["dir"] = json!(dir.to_string_lossy());
    opts["bundledDir"] = json!(bundled_llama_dir(&app));
    tauri::async_runtime::spawn_blocking(move || {
        models::install_llama_runtime(&opts, |p| {
            let _ = on_progress.send(p);
        })
    })
    .await
    .map_err(|e| format!("llama-server 下載工作失敗：{}", e))?
}

/// 整頁/框選快照原生剪貼簿（Windows CF_DIB）。
/// WebView2 的 navigator.clipboard.write 在整頁渲染（耗時）後常因
/// 使用者啟用逾時或權限被拒而失敗，畫面看起來就是「按了沒作用」；
/// 改由 Rust 直接寫系統剪貼簿，前端失敗時再退回 Web API。
#[tauri::command]
pub fn clipboard_write_image_rgba(width: u32, height: u32, rgba_base64: String) -> Result<bool, String> {
    let rgba = STANDARD.decode(rgba_base64.as_bytes()).map_err(|e| e.to_string())?;
    let dib = util::rgba_to_dib(width, height, &rgba)?;
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        #[link(name = "user32")]
        extern "system" {
            fn OpenClipboard(hwnd: *mut c_void) -> i32;
            fn EmptyClipboard() -> i32;
            fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
            fn CloseClipboard() -> i32;
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
            fn GlobalLock(mem: *mut c_void) -> *mut c_void;
            fn GlobalUnlock(mem: *mut c_void) -> i32;
            fn GlobalFree(mem: *mut c_void) -> *mut c_void;
        }
        unsafe {
            let mem = GlobalAlloc(0x0002, dib.len()); // GMEM_MOVEABLE
            if mem.is_null() { return Err("剪貼簿記憶體配置失敗".into()); }
            let dst = GlobalLock(mem);
            if dst.is_null() { GlobalFree(mem); return Err("剪貼簿記憶體鎖定失敗".into()); }
            std::ptr::copy_nonoverlapping(dib.as_ptr(), dst as *mut u8, dib.len());
            GlobalUnlock(mem);
            if OpenClipboard(std::ptr::null_mut()) == 0 {
                GlobalFree(mem);
                return Err("無法開啟系統剪貼簿（可能被其他程式占用）".into());
            }
            EmptyClipboard();
            let ok = !SetClipboardData(8, mem).is_null(); // CF_DIB，成功後所有權歸系統
            CloseClipboard();
            if !ok { GlobalFree(mem); return Err("寫入系統剪貼簿失敗".into()); }
        }
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = dib;
        Err("原生剪貼簿僅支援 Windows".into())
    }
}
