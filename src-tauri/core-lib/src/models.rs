//! 本機模型管理器（Rust 版，與 src/model-manager.js 同規格）。
//!
//! - HuggingFace 公開 API 搜尋 GGUF 模型、列 repo 內 GGUF 檔案與大小
//! - 下載（進度/速度/取消/Range 斷點續傳 .part 檔）、gated 帶 HF token
//! - 偵測並啟動 llama-server（llama.cpp，OpenAI 相容 /v1，預設 port 8080）
//!   或偵測本機 Ollama（預設 localhost:11434）pull/run
//! - 啟動後回傳要寫入偏好設定的 llm* 欄位，總結/翻譯直接可用
//! HF token 只存本機偏好設定、只放 Authorization 標頭，不寫 log、
//! 不出現在錯誤訊息（redact_token 保底遮罩）。
//! 下載重導向手動跟隨：跨 host 時移除 Authorization（HF resolve 會
//! 302 到 CDN 簽名網址，帶 token 過去可能被拒）。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const HF_DEFAULT_BASE: &str = "https://huggingface.co";
pub const LLAMA_DEFAULT_PORT: u64 = 8080;
pub const OLLAMA_DEFAULT_URL: &str = "http://localhost:11434";

/// v12：llama-server 內建打包（與 JS 版 LLAMA_RUNTIME 同規格）。
/// 官方 llama.cpp Windows Vulkan x64 固定版本二進位隨程式散布（CPU+GPU 都內建，#98）
/// （vendor/llama.cpp/，Tauri bundle.resources 打包到 llama.cpp/，
/// commands 以 opts.bundledDir 傳入 resource_dir/llama.cpp），
/// 使用者下載 GGUF 後一鍵啟動，不需安裝 Ollama/llama.cpp。
/// 取得/驗證：scripts/fetch-llama-server.js（官方 zip 驗 SHA-256，
/// 只留 llama-server.exe + 相依 DLL + ggml-cpu-* + ggml-vulkan.dll + 授權，
/// 24 檔 60,215,581 bytes；NOTICE 含 MIT 全文）。
/// v11.1 一鍵下載保留為內建檔缺失備援（<模型資料夾>/runtime/）。
/// 偵測順序：使用者指定 > 內建 > 一鍵下載 runtime > PATH。
/// 版本/URL/雜湊於 2026-12-23 實際下載核實（大小/SHA-256/PE）。
pub const LLAMA_RUNTIME_VERSION: &str = "b13642";
pub const LLAMA_RUNTIME_ASSET: &str = "llama-b13642-bin-win-vulkan-x64.zip";
pub const LLAMA_RUNTIME_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b13642/llama-b13642-bin-win-vulkan-x64.zip";
pub const LLAMA_RUNTIME_SHA256: &str =
    "bc28e0f0d391e16449a807cea6ff3ab49b036aaab85c621f5e629d81a30db3b8";
pub const LLAMA_RUNTIME_SIZE: u64 = 31_158_122;
pub const LLAMA_RUNTIME_SOURCE: &str = "https://github.com/ggml-org/llama.cpp";
/// GPU 版：官方 Vulkan x64 包（與 JS LLAMA_RUNTIME_VULKAN 同規格；
/// 2026-12-24 實際下載核實大小/SHA-256）。
pub const LLAMA_VULKAN_ASSET: &str = "llama-b13642-bin-win-vulkan-x64.zip";
pub const LLAMA_VULKAN_URL: &str = "https://github.com/ggml-org/llama.cpp/releases/download/b13642/llama-b13642-bin-win-vulkan-x64.zip";
pub const LLAMA_VULKAN_SHA256: &str =
    "bc28e0f0d391e16449a807cea6ff3ab49b036aaab85c621f5e629d81a30db3b8";
pub const LLAMA_VULKAN_SIZE: u64 = 31_158_122;
pub const VC_REDIST_URL: &str = "https://aka.ms/vs/17/release/vc_redist.x64.exe";
/// llama-server 相依 DLL（b13642 官方包 import 表核對，與 JS 同清單）。
pub const LLAMA_CORE_FILES: &[&str] = &[
    "llama-server-impl.dll", "llama-common.dll", "llama.dll", "mtmd.dll",
    "ggml.dll", "ggml-base.dll", "libomp.dll",
];
/// 啟動前檔案齊全性檢查：回缺失/損壞檔案清單（空=齊全）。
/// 缺檔明確報哪個檔，不等載入器丟 0xC0000135 才猜。
pub fn llama_missing_files(server_path: &Path, require_vulkan: bool) -> Vec<String> {
    let dir = server_path.parent().unwrap_or_else(|| Path::new(""));
    let mut missing: Vec<String> = Vec::new();
    let mut required: Vec<&str> = LLAMA_CORE_FILES.to_vec();
    if require_vulkan {
        required.push("ggml-vulkan.dll");
    }
    for name in required {
        match std::fs::metadata(dir.join(name)) {
            Ok(m) if m.len() > 0 => {}
            Ok(_) => missing.push(format!("{}（大小為 0，檔案損壞）", name)),
            Err(_) => missing.push(name.to_string()),
        }
    }
    let has_cpu_backend = std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten().any(|e| {
                let n = e.file_name().to_string_lossy().to_lowercase();
                n.starts_with("ggml-cpu-") && n.ends_with(".dll")
            })
        })
        .unwrap_or(false);
    if !has_cpu_backend {
        missing.push("ggml-cpu-*.dll（CPU backend，至少需一個）".to_string());
    }
    missing
}
pub fn format_exit_code(code: i32) -> String {
    format!("{}（0x{:08X}）", code, code as u32)
}
pub fn exit_code_meaning(code: i32) -> &'static str {
    match code {
        -1073741515 => "找不到 DLL（STATUS_DLL_NOT_FOUND）：常見是缺 Microsoft VC++ runtime（x64 版），也可能是程式內建 DLL 遺失或被防毒軟體隔離",
        -1073741701 => "DLL/執行檔架構不符或檔案損壞（STATUS_INVALID_IMAGE_FORMAT，例如 x86/x64 混用）",
        -1073741795 => "CPU 不支援該程式使用的指令（STATUS_ILLEGAL_INSTRUCTION，可能是 ggml-cpu variant 與 CPU 不符）",
        -1073741819 => "程式存取違規崩潰（STATUS_ACCESS_VIOLATION，常見於 GPU/Vulkan 驅動或模型檔損壞）",
        -1073741502 => "DLL 初始化失敗（STATUS_DLL_INIT_FAILED，常見於驅動/runtime 版本不符）",
        _ => "",
    }
}

pub fn llama_runtime_dir_variant(model_dir: &Path, variant: &str) -> PathBuf {
    model_dir.join("runtime").join(format!(
        "llama.cpp-{}{}",
        LLAMA_RUNTIME_VERSION,
        if variant == "vulkan" { "-vulkan" } else { "" }
    ))
}
pub fn llama_runtime_server_path_variant(model_dir: &Path, variant: &str) -> PathBuf {
    llama_runtime_dir_variant(model_dir, variant).join("llama-server.exe")
}
/// server 目錄是否有 GPU backend DLL（Vulkan 或 CUDA）
pub fn server_has_gpu_backend(server_path: &Path) -> bool {
    let dir = match server_path.parent() { Some(d) => d, None => return false };
    std::fs::read_dir(dir)
        .map(|rd| rd.flatten().any(|e| {
            let n = e.file_name().to_string_lossy().to_lowercase();
            n.starts_with("ggml-vulkan") || n.starts_with("ggml-cuda")
        }))
        .unwrap_or(false)
}

/// GPU 偵測：VRAM 優先讀登錄檔 HardwareInformation.qwMemorySize（64 位元）；
/// AdapterRAM 是 uint32，超過 4GB 截斷（RTX 5070 Ti 16GB 誤顯示 4GB），僅備援。
pub const GPU_DETECT_SCRIPT: &str = r#"$cls='HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'; $regs=@(Get-ChildItem $cls -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue }); Get-CimInstance Win32_VideoController | ForEach-Object { $n=$_.Name; $qw=($regs | Where-Object { $_.DriverDesc -eq $n } | Select-Object -First 1).'HardwareInformation.qwMemorySize'; $v=if($qw -gt 0){[uint64]$qw}else{[uint64]$_.AdapterRAM}; $n+'|'+$v }"#;
pub fn parse_gpu_list(text: &str) -> Value {
    let mut out: Vec<Value> = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        if t.is_empty() { continue; }
        let mut parts = t.split('|');
        let name = parts.next().unwrap_or("").trim();
        if name.is_empty() { continue; }
        let lower = name.to_lowercase();
        if lower.contains("microsoft basic") || lower.contains("remote display")
            || lower.contains("virtual") { continue; }
        let vram: u64 = parts.next().and_then(|v| v.trim().parse().ok()).unwrap_or(0);
        let idx = out.len();
        out.push(json!({
            "index": idx, "name": name,
            "vramBytes": if vram > 0 { json!(vram) } else { Value::Null },
            "device": format!("Vulkan{}", idx)
        }));
    }
    Value::Array(out)
}
/// 電腦資訊只偵測一次存下來（與 JS 版共用家目錄快取檔），
/// 不要每次開模型管理就重跑 PowerShell 彈命令視窗。
fn hw_cache_file() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
        .map(|h| PathBuf::from(h).join(".pdf-editor-tw-hardware.json"))
}
fn load_hw_cache() -> Value {
    hw_cache_file()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!({}))
}
fn save_hw_cache(key: &str, value: &Value) {
    let mut cache = load_hw_cache();
    if !cache.is_object() { cache = json!({}); }
    cache[key] = value.clone();
    if let Some(f) = hw_cache_file() {
        let _ = std::fs::write(f, cache.to_string());
    }
}
fn hw_mem_cache() -> &'static Mutex<HashMap<String, Value>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}
pub fn detect_gpus() -> Value {
    if let Some(v) = hw_mem_cache().lock().unwrap().get("gpus") { return v.clone(); }
    let cached = load_hw_cache().get("gpus").cloned();
    if let Some(g) = cached.filter(|g| g.as_array().map(|a| !a.is_empty()).unwrap_or(false)) {
        hw_mem_cache().lock().unwrap().insert("gpus".into(), g.clone());
        return g;
    }
    let gpus = detect_gpus_uncached();
    if gpus.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
        save_hw_cache("gpus", &gpus);
    }
    hw_mem_cache().lock().unwrap().insert("gpus".into(), gpus.clone());
    gpus
}
fn detect_gpus_uncached() -> Value {
    #[cfg(windows)]
    {
        let mut cmd = crate::util::no_window_command("powershell.exe");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command",
            GPU_DETECT_SCRIPT]);
        if let Ok(out) = cmd.output() {
            return parse_gpu_list(&String::from_utf8_lossy(&out.stdout));
        }
        json!([])
    }
    #[cfg(not(windows))]
    { json!([]) }
}
/// opts deviceMode auto|cpu|gpu（預設 auto=有 GPU 用 GPU）、gpuIndex、gpuLayers
/// 回 (device, gpu_index, gpu_layers, gpu_name, note)
pub fn resolve_device(opts: &Value, gpus: &Value) -> (String, u64, u64, String, String) {
    let mode = get_str(opts, "deviceMode");
    let mode = if ["auto", "cpu", "gpu"].contains(&mode) { mode } else { "auto" };
    let mut layers = opts.get("gpuLayers").and_then(|v| v.as_u64()).unwrap_or(999);
    if layers > 999 { layers = 999; }
    if mode == "cpu" {
        return ("cpu".into(), 0, 0, String::new(), "CPU 執行".into());
    }
    let list = gpus.as_array().cloned().unwrap_or_default();
    if list.is_empty() {
        let note = if mode == "gpu" {
            "未偵測到 GPU，改用 CPU 執行"
        } else { "未偵測到 GPU，用 CPU 執行" };
        return ("cpu".into(), 0, 0, String::new(), note.into());
    }
    let mut idx = opts.get("gpuIndex").and_then(|v| v.as_u64()).unwrap_or(0);
    if idx as usize >= list.len() { idx = 0; }
    let name = list[idx as usize]["name"].as_str().unwrap_or("").to_string();
    ("gpu".into(), idx, layers, name.clone(), format!("GPU 執行：{}", name))
}
/// 裝置參數（白名單化，避免任意參數注入）
pub fn device_args(device: &str, gpu_index: u64, gpu_layers: u64) -> Vec<String> {
    if device == "gpu" {
        vec!["--device".into(), format!("Vulkan{}", gpu_index.min(15)),
             "--n-gpu-layers".into(), gpu_layers.min(999).to_string()]
    } else {
        vec!["--n-gpu-layers".into(), "0".into()]
    }
}

pub fn llama_runtime_dir(model_dir: &Path) -> PathBuf {
    model_dir
        .join("runtime")
        .join(format!("llama.cpp-{}", LLAMA_RUNTIME_VERSION))
}
pub fn llama_runtime_server_path(model_dir: &Path) -> PathBuf {
    llama_runtime_dir(model_dir).join("llama-server.exe")
}
/// 內建 llama-server 路徑。bundled_dir: Some(dir)=只用該目錄
/// （Some("")=停用內建，測試隔離）；None=只看環境變數
/// PDF_EDITOR_LLAMA_DIR。正式路徑由呼叫端明確傳入
/// （Tauri commands 傳 resource_dir/llama.cpp，開發期 vendor/）。
pub fn bundled_llama_server_path(bundled_dir: Option<&str>) -> Option<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(env_dir) = std::env::var("PDF_EDITOR_LLAMA_DIR") {
        if !env_dir.is_empty() {
            dirs.push(PathBuf::from(env_dir));
        }
    }
    match bundled_dir {
        Some(dir) => {
            if !dir.is_empty() {
                dirs.push(PathBuf::from(dir));
            }
        }
        None => {}
    }
    for dir in dirs {
        let cand = dir.join("llama-server.exe");
        if cand.exists() {
            return Some(cand);
        }
    }
    None
}

/// opts 內 bundledDir 欄位轉 Option：有欄位（含空字串）=明確指定，
/// 無欄位=None（自動候選）。
fn bundled_dir_of(opts: &Value) -> Option<&str> {
    opts.get("bundledDir").and_then(|v| v.as_str())
}

pub fn llama_runtime_info(model_dir: &str, bundled_dir: Option<&str>) -> Value {
    let bundled_path = bundled_llama_server_path(bundled_dir);
    let (runtime_dir, downloaded_path, downloaded) = if model_dir.is_empty() {
        (String::new(), String::new(), false)
    } else {
        let dir = Path::new(model_dir);
        let server = llama_runtime_server_path(dir);
        let exists = server.exists();
        (
            llama_runtime_dir(dir).to_string_lossy().into_owned(),
            if exists {
                server.to_string_lossy().into_owned()
            } else {
                String::new()
            },
            exists,
        )
    };
    let (vulkan_dir, vulkan_path, vulkan_exists, vulkan_installed) = if model_dir.is_empty() {
        (String::new(), String::new(), false, false)
    } else {
        let vp = llama_runtime_server_path_variant(Path::new(model_dir), "vulkan");
        let exists = vp.exists();
        let ok = exists && server_has_gpu_backend(&vp);
        (
            llama_runtime_dir_variant(Path::new(model_dir), "vulkan")
                .to_string_lossy().into_owned(),
            vp.to_string_lossy().into_owned(), exists, ok,
        )
    };
    let bundled_has_gpu = bundled_path.as_ref()
        .map(|p| server_has_gpu_backend(p)).unwrap_or(false);
    let bundled_str = bundled_path
        .as_ref()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    json!({
        "version": LLAMA_RUNTIME_VERSION, "assetName": LLAMA_RUNTIME_ASSET,
        "url": LLAMA_RUNTIME_URL, "sha256": LLAMA_RUNTIME_SHA256,
        "sizeBytes": LLAMA_RUNTIME_SIZE, "license": "MIT",
        "source": LLAMA_RUNTIME_SOURCE,
        "runtimeDir": runtime_dir,
        // path/installed 供既有 UI 顯示：內建優先，其次一鍵下載
        "path": if !bundled_str.is_empty() { bundled_str.clone() } else if downloaded { downloaded_path.clone() } else { String::new() },
        "installed": bundled_path.is_some() || downloaded,
        "bundled": bundled_path.is_some(),
        "bundledPath": bundled_str,
        "downloaded": downloaded,
        "downloadedPath": downloaded_path,
        "expectedPath": if model_dir.is_empty() { String::new() }
            else { llama_runtime_server_path(Path::new(model_dir)).to_string_lossy().into_owned() },
        "bundledHasGpu": bundled_has_gpu,
        "vulkan": {
            "version": LLAMA_RUNTIME_VERSION, "variant": "vulkan",
            "assetName": LLAMA_VULKAN_ASSET, "url": LLAMA_VULKAN_URL,
            "sha256": LLAMA_VULKAN_SHA256, "sizeBytes": LLAMA_VULKAN_SIZE,
            "license": "MIT", "source": LLAMA_RUNTIME_SOURCE,
            "runtimeDir": vulkan_dir,
            "bundled": bundled_has_gpu,
            "path": if bundled_has_gpu { bundled_str.clone() } else if vulkan_exists { vulkan_path.clone() } else { String::new() },
            "expectedPath": vulkan_path, "downloaded": vulkan_exists,
            "installed": bundled_has_gpu || vulkan_installed
        }
    })
}
pub fn build_llama_args(model_path: &str, port: u64, extra: &[String]) -> Vec<String> {
    let mut args = vec![
        "--model".to_string(),
        model_path.to_string(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--port".to_string(),
        port.to_string(),
    ];
    args.extend(extra.iter().cloned());
    args
}

/// 輔助檔判定：mmproj（視覺投影）/ dflash（推測解碼草稿模型）
/// 都不能單獨啟動，下載主模型時自動配對、啟動時自動帶入。
pub fn is_mtp_aux_name(name: &str) -> bool {
    let n = name.to_lowercase().replace('\\', "/");
    let base = n.rsplit('/').next().unwrap_or(&n);
    n.contains("mtp") && (base.starts_with("mtp-") || base.starts_with("mtp_")
        || n.contains("/mtp/") || n.contains("mtp-draft") || n.contains("draft-mtp"))
}
pub fn is_lora_name(name: &str) -> bool {
    let n = name.to_lowercase().replace('\\', "/");
    let base = n.rsplit('/').next().unwrap_or(&n);
    ["lora", "adapter"].iter().any(|marker| {
        base.split(['-', '_', '.']).any(|seg| seg == *marker)
            || n.contains(&format!("/{}/", marker))
    })
}
pub fn has_builtin_mtp(name: &str) -> bool {
    !is_aux_model_name(name) && name.to_lowercase().contains("mtp")
}
pub fn is_aux_model_name(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("mmproj") || n.contains("dflash") || is_mtp_aux_name(name)
        || is_lora_name(name)
}
fn quant_tag(name: &str) -> &'static str {
    let q = name.to_uppercase();
    for t in ["Q4_K_M","Q8_0","Q6_K","Q5_K_M","Q4_K_S","BF16","F16","NVFP4"] {
        if q.contains(t) { return t; }
    }
    ""
}
/// 同資料夾（含 dflash/ 子資料夾）找輔助檔：同量化優先，
/// 其次偏好量化（mmproj F16/BF16、dflash Q4_K_M），頂層優先。
pub fn sibling_aux(model_path: &str, needle: &str) -> Option<PathBuf> {
    let dir = Path::new(model_path).parent()?;
    let main_name = Path::new(model_path).file_name()?.to_string_lossy().to_string();
    if is_aux_model_name(&main_name) { return None; }
    let mut cands: Vec<(i32, u64, PathBuf)> = Vec::new();
    let mut scan = |folder: &Path, top: bool, cands: &mut Vec<(i32,u64,PathBuf)>| {
        if let Ok(rd) = std::fs::read_dir(folder) {
            for e in rd.flatten() {
                let n = e.file_name().to_string_lossy().to_lowercase();
                if n.ends_with(".gguf") && (if needle == "mtp" {
                    is_mtp_aux_name(&n)
                } else { n.contains(needle) }) {
                    let mut score = if top { 10 } else { 0 };
                    let mq = quant_tag(&main_name);
                    if !mq.is_empty() && quant_tag(&n) == mq { score += 100; }
                    if (needle == "dflash" || needle == "mtp") && n.contains("q4_k_m") { score += 50; }
                    if needle == "mmproj" && (n.contains("f16") || n.contains("bf16")) { score += 50; }
                    let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                    cands.push((score, size, e.path()));
                }
            }
        }
    };
    scan(dir, true, &mut cands);
    scan(&dir.join("dflash"), false, &mut cands);
    scan(&dir.join("mtp"), false, &mut cands);
    cands.sort_by(|a,b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    cands.into_iter().next().map(|x| x.2)
}
/// 加速輔助檔家族鍵（與 JS model-manager.js familyKey 同規格）：
/// 去掉輔助檔標記與量化標籤後的主模型家族/版本名。
/// 例：Muse-Glimmer-1.5-30B-UD-IQ2_XXS 與
/// dflash-Muse-Glimmer-1.5-30B-Q4_K_M 同鍵 muse-glimmer-1.5-30b。
pub fn aux_family_key(name: &str) -> String {
    let base = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(name)
        .to_lowercase();
    let base = base.strip_suffix(".gguf").unwrap_or(&base);
    let segs: Vec<&str> = base.split(['-', '_']).filter(|x| !x.is_empty()).collect();
    let is_quant = |seg: &str| -> bool {
        if ["bf16", "f16", "f32", "nvfp4"].contains(&seg) {
            return true;
        }
        let mut chars = seg.chars();
        match chars.next() {
            Some('q') => {
                let rest: String = chars.collect();
                !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit())
            }
            Some('i') => {
                // iq2 / iq3 / iq4
                let rest: String = chars.collect();
                rest.len() >= 2
                    && rest.starts_with('q')
                    && rest[1..].chars().all(|c| c.is_ascii_digit())
            }
            _ => false,
        }
    };
    let mut kept: Vec<&str> = Vec::new();
    let mut i = 0;
    while i < segs.len() {
        let seg = segs[i];
        let is_aux_marker = seg == "mtp"
            || seg == "mmproj"
            || seg == "draft"
            || seg == "lora"
            || seg == "adapter"
            || (seg.starts_with("dflash")
                && seg[6..].chars().all(|c| c.is_ascii_digit()));
        if is_aux_marker {
            i += 1;
            continue;
        }
        if seg == "ud" && i + 1 < segs.len() && is_quant(segs[i + 1]) {
            i += 1;
            continue;
        }
        if is_quant(seg) {
            // 量化後綴段一併去掉：Q4_K_M 的 k/m、IQ2_XXS 的 xxs、Q8_0 的 0
            i += 1;
            while i < segs.len()
                && (["k", "m", "s", "l", "xxs", "xs", "0"].contains(&segs[i])
                    || segs[i].chars().all(|c| c.is_ascii_digit()))
            {
                i += 1;
            }
            continue;
        }
        kept.push(seg);
        i += 1;
    }
    kept.join("-")
}

/// 加速輔助檔是否適用於主模型（同家族/版本、檔案不太小）。
/// 與 JS auxApplicable 同規格；size 為 None（檔案不存在/未知）時不以大小判斷。
pub fn aux_applicable(aux_name: &str, main_name: &str, size: Option<u64>) -> Result<(), String> {
    const AUX_MIN_BYTES: u64 = 50 * 1024 * 1024;
    if is_aux_model_name(main_name) {
        return Err("主模型本身是輔助檔".to_string());
    }
    if let Some(sz) = size {
        if sz > 0 && sz < AUX_MIN_BYTES {
            return Err("加速輔助檔太小，疑似殘檔或不適用".to_string());
        }
    }
    let mk = aux_family_key(main_name);
    let ak = aux_family_key(aux_name);
    // 包含判斷加長度下限，避免家族鍵太短（如 "m"）誤配異家族加速檔
    let contains_ok = mk.len().min(ak.len()) >= 4
        && (ak.contains(&mk) || mk.contains(&ak));
    if mk.is_empty() || ak.is_empty() || !(ak == mk || contains_ok) {
        return Err(format!(
            "加速檔與主模型家族/版本不對應（{} ≠ {}）",
            ak, mk
        ));
    }
    Ok(())
}

/// 輔助檔啟動參數（mmproj + dflash 推測解碼加速）。
/// #168/#138：視覺/加速模型由使用者自行挑選，不自動配對——未挑選
/// （None/空字串）就不帶入。舊版 Rust 忽略前端挑選、自動配同資料夾
/// 任一 dflash（wang 情境：主模型 UD-IQ2_XXS 被自動配上不相容加速檔
/// 載入失敗），與 JS 版行為不一致，現改為同規格。挑選了但與主模型
/// 家族不對應/太小的加速檔直接略過並回傳說明，不讓它弄壞啟動；
/// 挑選且適用但載入仍失敗時，由 start_llama 退回不用加速重啟。
/// 回傳 (args, mmproj 名, draft 名, LoRA 名, 說明)。
pub fn aux_llama_args(
    model_path: &str,
    mmproj_choice: Option<&str>,
    draft_choice: Option<&str>,
    lora_choice: Option<&str>,
    no_mmproj: bool,
    no_dflash: bool,
    no_lora: bool,
    gpu: bool,
) -> (Vec<String>, String, String, String, Vec<String>) {
    let mut args = Vec::new();
    let mut mm_name = String::new();
    let mut draft_name = String::new();
    let mut lora_name = String::new();
    let mut notes: Vec<String> = Vec::new();
    let main_name = Path::new(model_path)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    if is_aux_model_name(&main_name) {
        return (args, mm_name, draft_name, lora_name, notes);
    }
    if !no_mmproj {
        if let Some(mm) = mmproj_choice.map(str::trim).filter(|x| !x.is_empty()) {
            let name = Path::new(mm)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if name.to_lowercase().contains("mmproj") && name.to_lowercase().ends_with(".gguf") {
                mm_name = name;
                args.push("--mmproj".to_string());
                args.push(mm.to_string());
            } else {
                notes.push(format!(
                    "已略過挑選的視覺檔（不是 mmproj GGUF）：{}",
                    name
                ));
            }
        }
    }
    if !no_dflash {
        match draft_choice.map(str::trim).filter(|x| !x.is_empty()) {
            Some("__builtin__") => {
                if has_builtin_mtp(&main_name) {
                    draft_name = "內建 MTP".to_string();
                    args.push("--spec-type".to_string());
                    args.push("draft-mtp".to_string());
                    args.push("--spec-draft-n-max".to_string());
                    args.push("15".to_string());
                }
            }
            Some(draft) => {
                let name = Path::new(draft)
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                let is_dflash = name.to_lowercase().contains("dflash");
                let is_mtp = is_mtp_aux_name(&name);
                let size = std::fs::metadata(draft).map(|m| m.len()).ok();
                if (!is_dflash && !is_mtp) || !name.to_lowercase().ends_with(".gguf") {
                    notes.push(format!(
                        "已略過挑選的加速檔（不是 dflash/mtp GGUF）：{}",
                        name
                    ));
                } else if let Err(reason) = aux_applicable(&name, &main_name, size) {
                    notes.push(format!(
                        "已略過不適用的加速檔 {}（{}），改為不用加速啟動",
                        name, reason
                    ));
                } else {
                    draft_name = name;
                    args.push("--model-draft".to_string());
                    args.push(draft.to_string());
                    args.push("--spec-type".to_string());
                    args.push(if is_mtp { "draft-mtp" } else { "draft-dflash" }.to_string());
                    args.push("--spec-draft-n-max".to_string());
                    args.push("15".to_string());
                    args.push("--spec-draft-ngl".to_string());
                    args.push(if gpu { "999".to_string() } else { "0".to_string() });
                }
            }
            None => {}
        }
    }
    // LoRA 由使用者自行挑選：未選就不套用，不自動配對；明確選了
    // 就帶入 --lora，載入失敗由 start_llama 退回不用 LoRA 重啟。
    if !no_lora {
        if let Some(lora) = lora_choice.map(str::trim).filter(|x| !x.is_empty()) {
            let name = Path::new(lora)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if is_lora_name(&name) && name.to_lowercase().ends_with(".gguf") {
                lora_name = name;
                args.push("--lora".to_string());
                args.push(lora.to_string());
            } else {
                notes.push(format!(
                    "已略過挑選的 LoRA 檔（不是 LoRA GGUF）：{}",
                    name
                ));
            }
        }
    }
    (args, mm_name, draft_name, lora_name, notes)
}

/// 推薦清單（與 JS 版 RECOMMENDED 同步；大小為約略值，
/// 實際以下載前即時抓取的檔案大小與授權為準）。
pub fn recommended_json() -> Value {
    json!([
        {
            "repoId": "unsloth/gemma-4-E2B-it-GGUF",
            "fileName": "gemma-4-E2B-it-Q3_K_M.gguf",
            "label": "gemma-4-E2B（Q3_K_M）★ 優先推薦",
            "sizeBytesApprox": 2_400_000_000u64, "ramGb": 8, "license": "apache-2.0",
            "ollamaModel": "",
            "note": "優先推薦主力：夠用、速度與品質平衡，繁中總結/翻譯好用；可自行勾選下載 mmproj 視覺與 MTP 加速輔助檔（MTP 優先，DFlash 為備選，二選一即可）。"
        },
        {
            "repoId": "unsloth/gemma-4-26B-A4B-it-GGUF",
            "fileName": "gemma-4-26B-A4B-it-UD-Q3_K_M.gguf",
            "label": "gemma-4-26B-A4B（UD-Q3_K_M）高品質",
            "sizeBytesApprox": 11_900_000_000u64, "ramGb": 24, "license": "apache-2.0",
            "ollamaModel": "",
            "note": "高品質選項：檔案與記憶體需求大，適合顯存/記憶體充足的電腦；一般使用先選上方 gemma-4-E2B 即可。輔助檔同樣自行勾選，MTP 優先、DFlash 備選。"
        }
    ])
}

/* ---------- 純函式 ---------- */

pub fn format_bytes(n: Option<u64>) -> String {
    let n = match n {
        Some(v) => v,
        None => return "未知大小".into(),
    };
    if n < 1024 {
        return format!("{} B", n);
    }
    let units = ["KB", "MB", "GB", "TB"];
    let mut v = n as f64 / 1024.0;
    let mut i = 0;
    while v >= 1024.0 && i < units.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if v >= 100.0 {
        format!("{:.0} {}", v, units[i])
    } else {
        format!("{:.1} {}", v, units[i])
    }
}

pub fn quant_of(file_name: &str) -> String {
    let upper = file_name.to_uppercase();
    for q in [
        "IQ1_S", "IQ1_M", "IQ2_XXS", "IQ2_XS", "IQ2_S", "IQ2_M", "IQ3_XXS", "IQ3_XS",
        "IQ3_S", "IQ3_M", "IQ4_XS", "IQ4_NL", "Q2_K", "Q3_K_S", "Q3_K_M", "Q3_K_L",
        "Q4_0", "Q4_1", "Q4_K_S", "Q4_K_M", "Q5_0", "Q5_1", "Q5_K_S", "Q5_K_M",
        "Q6_K", "Q8_0", "F16", "F32", "BF16",
    ] {
        if upper.contains(q) {
            return q.to_string();
        }
    }
    String::new()
}

pub fn license_of(model: &Value) -> String {
    if let Some(lic) = model.pointer("/cardData/license") {
        if let Some(s) = lic.as_str() {
            return s.to_string();
        }
        if let Some(arr) = lic.as_array() {
            let parts: Vec<&str> = arr.iter().filter_map(|v| v.as_str()).collect();
            if !parts.is_empty() {
                return parts.join(", ");
            }
        }
    }
    if let Some(tags) = model.get("tags").and_then(|v| v.as_array()) {
        for t in tags {
            if let Some(s) = t.as_str() {
                if let Some(rest) = s.strip_prefix("license:") {
                    return rest.to_string();
                }
            }
        }
    }
    String::new()
}

pub fn parse_search_results(json: &Value) -> Value {
    let arr = match json.as_array() {
        Some(a) => a,
        None => return json!([]),
    };
    let out: Vec<Value> = arr
        .iter()
        .filter(|m| m.get("id").and_then(|v| v.as_str()).is_some())
        .map(|m| {
            json!({
                "id": m["id"].as_str().unwrap_or(""),
                "downloads": m.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
                "likes": m.get("likes").and_then(|v| v.as_u64()).unwrap_or(0),
                "license": license_of(m),
                "gated": m.get("gated").cloned().unwrap_or(json!(false)),
                "pipelineTag": m.get("pipeline_tag").and_then(|v| v.as_str()).unwrap_or(""),
                "lastModified": m.get("lastModified").and_then(|v| v.as_str()).unwrap_or(""),
            })
        })
        .collect();
    Value::Array(out)
}

pub fn parse_model_files(json: &Value) -> Value {
    let mut files: Vec<Value> = json
        .get("siblings")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| {
                    let name = s.get("rfilename").and_then(|v| v.as_str())?;
                    if !name.to_lowercase().ends_with(".gguf") {
                        return None;
                    }
                    Some(json!({
                        "name": name,
                        "size": s.get("size").and_then(|v| v.as_u64()),
                        "quant": quant_of(name),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort_by_key(|f| f.get("size").and_then(|v| v.as_u64()).unwrap_or(0));
    json!({
        "id": json.get("id").and_then(|v| v.as_str()).unwrap_or(""),
        "license": license_of(json),
        "gated": json.get("gated").cloned().unwrap_or(json!(false)),
        "downloads": json.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
        "likes": json.get("likes").and_then(|v| v.as_u64()).unwrap_or(0),
        "files": files,
    })
}

fn enc_segment(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn enc_path(s: &str) -> String {
    s.split('/').map(enc_segment).collect::<Vec<_>>().join("/")
}

pub fn build_search_url(api_base: &str, search: &str, sort: &str, limit: u64) -> String {
    let base = if api_base.is_empty() { HF_DEFAULT_BASE } else { api_base }
        .trim_end_matches('/');
    let sort = if ["downloads", "likes", "lastModified"].contains(&sort) {
        sort
    } else {
        "downloads"
    };
    let limit = limit.clamp(1, 100);
    format!(
        "{}/api/models?search={}&filter=gguf&sort={}&direction=-1&limit={}&full=true",
        base,
        enc_segment(search),
        sort,
        limit
    )
}

pub fn valid_repo_id(repo_id: &str) -> bool {
    let parts: Vec<&str> = repo_id.split('/').collect();
    parts.len() == 2
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.chars().next().map(|c| c.is_ascii_alphanumeric()).unwrap_or(false)
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        })
}

pub fn valid_file_name(file_name: &str) -> bool {
    !file_name.is_empty()
        && !file_name.contains('\\')
        && !file_name.starts_with('/')
        && file_name.to_lowercase().ends_with(".gguf")
        && file_name
            .split('/')
            .all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

pub fn repo_folder_name(repo_id: &str) -> String {
    // 與 JS 版一致：owner__repo（v12.1 前 Rust 誤用單底線，清單還原 repo 失敗）
    repo_id
        .chars()
        .map(|c| {
            if "\\/:*?\"<>|".contains(c) {
                "__".to_string()
            } else {
                c.to_string()
            }
        })
        .collect()
}

pub fn decode_repo_folder(folder: &str) -> String {
    let repo_id = if folder.contains("__") {
        folder.replacen("__", "/", 1)
    } else if folder.contains('_') {
        folder.replacen('_', "/", 1) // 舊單底線格式
    } else {
        String::new()
    };
    if valid_repo_id(&repo_id) {
        repo_id
    } else {
        String::new()
    }
}

pub fn local_model_path(dir: &Path, repo_id: &str, file_name: &str) -> PathBuf {
    let base = Path::new(file_name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| file_name.to_string());
    let dest = dir.join(repo_folder_name(repo_id)).join(&base);
    // 舊單底線資料夾已有 .part/完成檔時沿用，續傳不遺失已下載部分
    let legacy_folder: String = repo_id
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    let legacy = dir.join(legacy_folder).join(&base);
    let part_of = |p: &PathBuf| PathBuf::from(format!("{}.part", p.to_string_lossy()));
    // 主模型在舊單底線資料夾時，補下載 mmproj 也必須放同一資料夾
    if legacy != dest
        && !dest.exists()
        && !part_of(&dest).exists()
        && (legacy.exists()
            || part_of(&legacy).exists()
            || legacy.parent().map(|p| p.exists()).unwrap_or(false))
    {
        return legacy;
    }
    dest
}

/// 補下載指定資料夾：只接受該 repo 的新/舊資料夾名，避免任意路徑寫入。
pub fn dest_dir_path(dest_dir: &str, repo_id: &str, file_name: &str) -> Result<Option<PathBuf>, String> {
    if dest_dir.is_empty() {
        return Ok(None);
    }
    let folder = Path::new(dest_dir.trim_end_matches(['/', '\\']))
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let legacy_folder: String = repo_id
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    if folder != repo_folder_name(repo_id) && folder != legacy_folder {
        return Err("補下載資料夾與主模型資料夾不一致，已取消下載。".into());
    }
    let base = Path::new(file_name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| file_name.to_string());
    Ok(Some(Path::new(dest_dir).join(base)))
}

fn write_model_sidecar(dest: &Path, repo_id: &str, file_name: &str) {
    if let Some(parent) = dest.parent() {
        let _ = std::fs::write(
            parent.join(".model.json"),
            json!({ "repoId": repo_id, "fileName": file_name }).to_string(),
        );
    }
}

fn read_model_sidecar(folder: &Path) -> String {
    let text = std::fs::read_to_string(folder.join(".model.json")).unwrap_or_default();
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    let repo_id = v.get("repoId").and_then(|x| x.as_str()).unwrap_or("");
    if valid_repo_id(repo_id) {
        repo_id.to_string()
    } else {
        String::new()
    }
}

pub fn redact_token(text: &str, token: &str) -> String {
    let mut s = crate::llm::redact_key(text, token);
    // hf_<token> 樣式遮罩
    while let Some(idx) = s.find("hf_") {
        let after = &s[idx + 3..];
        let token_len: usize = after
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .map(|c| c.len_utf8())
            .sum();
        if token_len >= 8 {
            s = format!("{}***{}", &s[..idx], &after[token_len..]);
        } else {
            break;
        }
    }
    s
}

fn http_error(status: u16, what: &str, token: &str, body: &str) -> String {
    let msg = match status {
        401 | 403 => format!(
            "{}失敗（HTTP {}）：此模型可能為 gated（需先在 HuggingFace 模型頁同意授權條款），\
             或 HF token 無效/權限不足。請在模型管理面板填入 HF token\
             （HuggingFace 網站 Settings → Access Tokens 建立，只存本機），並確認已同意該模型授權。",
            what, status
        ),
        404 => format!(
            "{}失敗（HTTP 404）：找不到該模型或檔案，請確認 repo id / 檔名正確。",
            what
        ),
        429 => format!(
            "{}失敗（HTTP 429）：請求太頻繁，請稍後再試（填 HF token 可提高額度）。",
            what
        ),
        _ => {
            if body.is_empty() {
                format!("{}失敗（HTTP {}）", what, status)
            } else {
                format!(
                    "{}失敗（HTTP {}）：{}",
                    what,
                    status,
                    body.chars().take(300).collect::<String>()
                )
            }
        }
    };
    redact_token(&msg, token)
}

fn get_str<'a>(opts: &'a Value, key: &str) -> &'a str {
    opts.get(key).and_then(|v| v.as_str()).unwrap_or("")
}

/* ---------- HTTP（手動重導向、跨 host 移除 Authorization） ---------- */

fn host_of(url: &str) -> String {
    let rest = url.split("://").nth(1).unwrap_or(url);
    rest.split('/').next().unwrap_or("").to_lowercase()
}

fn resolve_location(base_url: &str, location: &str) -> String {
    if location.starts_with("http://") || location.starts_with("https://") {
        return location.to_string();
    }
    let scheme_end = base_url.find("://").map(|i| i + 3).unwrap_or(0);
    let host_end = base_url[scheme_end..]
        .find('/')
        .map(|i| scheme_end + i)
        .unwrap_or(base_url.len());
    if location.starts_with('/') {
        format!("{}{}", &base_url[..host_end], location)
    } else {
        let dir_end = base_url.rfind('/').unwrap_or(host_end);
        format!("{}/{}", &base_url[..dir_end], location)
    }
}

/// GET，回傳任何狀態碼的 Response（4xx/5xx 也回 Ok，由呼叫端判斷）；
/// 只有傳輸層錯誤回 Err。overall_timeout 為 None 時只設連線/讀取逾時
/// （大檔下載用，避免整體逾時中斷）。
fn http_get(
    url: &str,
    token: &str,
    range_from: Option<u64>,
    overall_timeout: Option<Duration>,
) -> Result<ureq::Response, String> {
    let mut current = url.to_string();
    let mut send_token = !token.is_empty();
    for _ in 0..=5 {
        let mut builder = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout_connect(Duration::from_secs(15))
            .timeout_read(Duration::from_secs(120));
        if let Some(t) = overall_timeout {
            builder = builder.timeout(t);
        }
        let agent = builder.build();
        let mut req = agent.get(&current);
        if send_token {
            req = req.set("Authorization", &format!("Bearer {}", token));
        }
        if let Some(from) = range_from {
            if from > 0 {
                req = req.set("Range", &format!("bytes={}-", from));
            }
        }
        let resp = match req.call() {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(ureq::Error::Transport(t)) => {
                return Err(redact_token(
                    &format!("連線失敗（{}）：{}", current.split('?').next().unwrap_or(""), t),
                    token,
                ))
            }
        };
        let status = resp.status();
        if [301, 302, 303, 307, 308].contains(&status) {
            if let Some(loc) = resp.header("location") {
                let next = resolve_location(&current, loc);
                if host_of(&next) != host_of(&current) {
                    send_token = false;
                }
                current = next;
                continue;
            }
        }
        return Ok(resp);
    }
    Err("重導向次數過多".into())
}

fn hf_get_json(url: &str, token: &str) -> Result<Value, String> {
    let resp = http_get(url, token, None, Some(Duration::from_secs(30)))
        .map_err(|e| format!("連不上 HuggingFace，請確認網路連線。{}", e))?;
    let status = resp.status();
    let mut text = String::new();
    let _ = resp
        .into_reader()
        .take(32 * 1024 * 1024)
        .read_to_string(&mut text);
    if !(200..300).contains(&status) {
        return Err(http_error(status, "HuggingFace 查詢", token, &text));
    }
    serde_json::from_str(&text).map_err(|e| format!("HuggingFace 回應不是 JSON：{}", e))
}

pub fn hf_search(opts: &Value) -> Result<Value, String> {
    let url = build_search_url(
        get_str(opts, "apiBase"),
        get_str(opts, "search"),
        get_str(opts, "sort"),
        opts.get("limit").and_then(|v| v.as_u64()).unwrap_or(20),
    );
    let json = hf_get_json(&url, get_str(opts, "token"))?;
    Ok(parse_search_results(&json))
}

pub fn hf_files(opts: &Value) -> Result<Value, String> {
    let repo_id = get_str(opts, "repoId");
    if !valid_repo_id(repo_id) {
        return Err(format!("repo id 格式不對（應為 owner/name）：{}", repo_id));
    }
    let base = {
        let b = get_str(opts, "apiBase");
        if b.is_empty() { HF_DEFAULT_BASE } else { b }.trim_end_matches('/')
    };
    let url = format!("{}/api/models/{}?blobs=true", base, enc_path(repo_id));
    let json = hf_get_json(&url, get_str(opts, "token"))?;
    Ok(parse_model_files(&json))
}

/* ---------- 下載（進度/速度/取消/Range 續傳） ---------- */

fn downloads_registry() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    static REG: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn cancel_download(id: &str) -> bool {
    if let Some(flag) = downloads_registry().lock().unwrap().get(id) {
        flag.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

pub fn list_active_downloads() -> Value {
    let ids: Vec<Value> = downloads_registry()
        .lock()
        .unwrap()
        .keys()
        .map(|id| json!({ "id": id }))
        .collect();
    Value::Array(ids)
}

fn cancelled_error() -> String {
    "下載已取消（.part 檔保留，下次下載會自動續傳）。".into()
}

/// opts: {id, repoId, fileName, dir, token, apiBase}
/// on_progress 收到 {kind:"download", id, received, total, percent, speedBps, resumedFrom}
pub fn download_model(
    opts: &Value,
    mut on_progress: impl FnMut(Value),
) -> Result<Value, String> {
    let repo_id = get_str(opts, "repoId");
    let file_name = get_str(opts, "fileName");
    let dir = get_str(opts, "dir");
    let token = get_str(opts, "token");
    let id = {
        let v = get_str(opts, "id");
        if v.is_empty() {
            format!(
                "dl-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            )
        } else {
            v.to_string()
        }
    };
    if !valid_repo_id(repo_id) {
        return Err(format!("repo id 格式不對（應為 owner/name）：{}", repo_id));
    }
    if !valid_file_name(file_name) {
        return Err(format!("檔案名稱不合法（需為 .gguf 相對路徑）：{}", file_name));
    }
    if dir.is_empty() {
        return Err("尚未指定模型資料夾。".into());
    }
    let dest = dest_dir_path(get_str(opts, "destDir"), repo_id, file_name)?
        .unwrap_or_else(|| local_model_path(Path::new(dir), repo_id, file_name));
    let part = PathBuf::from(format!("{}.part", dest.to_string_lossy()));
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("建立模型資料夾失敗：{}", e))?;
    }
    write_model_sidecar(&dest, repo_id, file_name);
    let mut resumed_from = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if resumed_from == 0 && dest.exists() {
        let size = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
        return Ok(json!({
            "id": id, "path": dest.to_string_lossy(), "size": size,
            "resumedFrom": 0, "alreadyComplete": true
        }));
    }

    let cancel_flag = Arc::new(AtomicBool::new(false));
    downloads_registry()
        .lock()
        .unwrap()
        .insert(id.clone(), cancel_flag.clone());
    let result = download_inner(
        opts, &id, &dest, &part, &mut resumed_from, &cancel_flag, &mut on_progress,
    );
    downloads_registry().lock().unwrap().remove(&id);
    let _ = token;
    result
}

fn download_inner(
    opts: &Value,
    id: &str,
    dest: &Path,
    part: &Path,
    resumed_from: &mut u64,
    cancel_flag: &Arc<AtomicBool>,
    on_progress: &mut impl FnMut(Value),
) -> Result<Value, String> {
    let repo_id = get_str(opts, "repoId");
    let file_name = get_str(opts, "fileName");
    let token = get_str(opts, "token");
    let base = {
        let b = get_str(opts, "apiBase");
        if b.is_empty() { HF_DEFAULT_BASE } else { b }.trim_end_matches('/')
    };
    let url = format!(
        "{}/{}/resolve/main/{}",
        base,
        enc_path(repo_id),
        enc_path(file_name)
    );
    let resp = http_get(&url, token, Some(*resumed_from), None)
        .map_err(|e| format!("下載連線失敗：{}", e))?;
    let status = resp.status();

    if status == 416 && *resumed_from > 0 {
        std::fs::rename(part, dest).map_err(|e| format!("模型檔轉正失敗：{}", e))?;
        on_progress(json!({
            "kind": "download", "id": id, "repoId": repo_id, "fileName": file_name,
            "received": *resumed_from, "total": *resumed_from, "percent": 100.0,
            "speedBps": 0, "resumedFrom": *resumed_from
        }));
        return Ok(json!({
            "id": id, "path": dest.to_string_lossy(), "size": *resumed_from,
            "resumedFrom": *resumed_from, "alreadyComplete": true
        }));
    }
    if !(200..300).contains(&status) {
        let mut body = String::new();
        let _ = resp.into_reader().take(8192).read_to_string(&mut body);
        return Err(http_error(status, "模型下載", token, &body));
    }

    let append = status == 206 && *resumed_from > 0;
    if !append {
        *resumed_from = 0;
    }
    let range_total = resp
        .header("content-range")
        .and_then(|v| v.rsplit('/').next().and_then(|n| n.trim().parse::<u64>().ok()));
    let content_length = resp
        .header("content-length")
        .and_then(|v| v.trim().parse::<u64>().ok());
    let total: Option<u64> = range_total.or_else(|| {
        content_length.map(|n| n + if append { *resumed_from } else { 0 })
    });

    let mut received: u64 = if append { *resumed_from } else { 0 };
    let mut out = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(part)
        .map_err(|e| format!("開啟 .part 檔失敗：{}", e))?;
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 64 * 1024];
    let mut last_emit = Instant::now() - Duration::from_millis(200);
    let mut last_sample_at = Instant::now();
    let mut last_sample_bytes = received;
    let mut speed_bps: u64 = 0;
    use std::io::Write;
    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err(cancelled_error());
        }
        let n = reader.read(&mut buf).map_err(|e| {
            redact_token(
                &format!("下載中斷（已保留 .part 檔，可續傳）：{}", e),
                token,
            )
        })?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n])
            .map_err(|e| format!("寫入模型檔失敗（磁碟空間不足？）：{}", e))?;
        received += n as u64;
        if last_emit.elapsed() >= Duration::from_millis(100) {
            last_emit = Instant::now();
            if last_sample_at.elapsed() >= Duration::from_millis(500) {
                speed_bps = ((received - last_sample_bytes) as f64
                    / last_sample_at.elapsed().as_secs_f64()) as u64;
                last_sample_at = Instant::now();
                last_sample_bytes = received;
            }
            on_progress(json!({
                "kind": "download", "id": id, "repoId": repo_id, "fileName": file_name,
                "received": received, "total": total,
                "percent": total.map(|t| (received as f64 * 100.0 / t as f64).min(100.0)),
                "speedBps": speed_bps, "resumedFrom": *resumed_from
            }));
        }
    }
    out.flush().ok();
    drop(out);

    let final_size = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    if let Some(t) = total {
        if final_size != t {
            return Err(format!(
                "下載大小不符（收到 {}，應為 {}），已保留 .part 檔，請再按一次下載續傳。",
                format_bytes(Some(final_size)),
                format_bytes(Some(t))
            ));
        }
    }
    std::fs::rename(part, dest).map_err(|e| format!("模型檔轉正失敗：{}", e))?;
    on_progress(json!({
        "kind": "download", "id": id, "repoId": repo_id, "fileName": file_name,
        "received": final_size, "total": total.or(Some(final_size)), "percent": 100.0,
        "speedBps": speed_bps, "resumedFrom": *resumed_from
    }));
    Ok(json!({
        "id": id, "path": dest.to_string_lossy(), "size": final_size,
        "resumedFrom": *resumed_from
    }))
}

pub fn list_local_models(dir: &Path) -> Value {
    let mut out: Vec<Value> = Vec::new();
    fn scan(folder: &Path, repo_folder: &str, out: &mut Vec<Value>) {
        let repo_id = if repo_folder.is_empty() {
            String::new()
        } else {
            let from_sidecar = read_model_sidecar(folder);
            if from_sidecar.is_empty() {
                decode_repo_folder(repo_folder)
            } else {
                from_sidecar
            }
        };
        let entries = match std::fs::read_dir(folder) {
            Ok(e) => e,
            Err(_) => return,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if path.is_dir() && repo_folder.is_empty() {
                scan(&path, &name, out);
                continue;
            }
            if !path.is_file() {
                continue;
            }
            let lower = name.to_lowercase();
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            if lower.ends_with(".gguf") {
                out.push(json!({
                    "name": name, "path": path.to_string_lossy(),
                    "repoFolder": repo_folder, "repoId": repo_id, "size": size,
                    "partial": false, "partSize": 0
                }));
            } else if lower.ends_with(".gguf.part") {
                let full = path.to_string_lossy().into_owned();
                out.push(json!({
                    "name": name.trim_end_matches(".part"),
                    "path": full.trim_end_matches(".part"),
                    "repoFolder": repo_folder, "repoId": repo_id, "size": 0,
                    "partial": true, "partSize": size
                }));
            }
        }
    }
    if dir.exists() {
        scan(dir, "", &mut out);
    }
    let complete: std::collections::HashSet<String> = out
        .iter()
        .filter(|m| m["partial"] == json!(false))
        .filter_map(|m| m["path"].as_str().map(|s| s.to_string()))
        .collect();
    out.retain(|m| {
        m["partial"] == json!(false)
            || !complete.contains(m["path"].as_str().unwrap_or(""))
    });
    out.sort_by(|a, b| {
        a["name"].as_str().unwrap_or("").cmp(b["name"].as_str().unwrap_or(""))
    });
    Value::Array(out)
}

/// 刪除模型檔：aux_only=true 只刪使用者選到的單一輔助檔（視覺/加速/LoRA），
/// 不連主模型或其他輔助檔一起刪；aux_only=false 刪主模型與同資料夾輔助檔。
/// 路徑必須在模型資料夾內，aux_only 只接受輔助檔 GGUF，避免誤刪主模型。
pub fn delete_model_files(dir: &Path, target: &Path, aux_only: bool)
    -> Result<Vec<String>, String> {
    let canon_dir = dir.canonicalize().map_err(|e| e.to_string())?;
    let canon = target.canonicalize()
        .map_err(|e| format!("模型檔案不存在：{}", e))?;
    if canon == canon_dir || !canon.starts_with(&canon_dir) {
        return Err("拒絕刪除模型資料夾外的檔案".to_string());
    }
    if aux_only {
        let name = canon.file_name().unwrap_or_default().to_string_lossy();
        if !is_aux_model_name(&name)
            || !name.to_lowercase().ends_with(".gguf") {
            return Err("拒絕刪除：不是視覺/加速/LoRA 輔助檔".to_string());
        }
        std::fs::remove_file(&canon)
            .map_err(|e| format!("刪除失敗（檔案可能被占用）：{}", e))?;
        return Ok(vec![canon.to_string_lossy().into_owned()]);
    }
    let mut deleted = Vec::new();
    let parent = canon.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    if let Ok(rd) = std::fs::read_dir(&parent) {
        for e in rd.flatten() {
            let p = e.path();
            let n = p.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
            if p == canon || is_aux_model_name(&n)
                || n.ends_with(".part") || n == ".model.json" {
                if std::fs::remove_file(&p).is_ok() {
                    deleted.push(p.to_string_lossy().into_owned());
                }
            }
        }
    }
    if deleted.is_empty() {
        return Err("刪除失敗（檔案可能被占用）".to_string());
    }
    Ok(deleted)
}

/* ---------- llama-server 偵測 ---------- */

pub fn detect_llama_server(
    explicit_path: &str,
    model_dir: &str,
    bundled_dir: Option<&str>,
) -> Value {
    let mut r = detect_llama_server_inner(explicit_path, model_dir, bundled_dir);
    // 狀態查詢就先告訴 UI 缺哪些 DLL
    if r["found"] == json!(true) {
        if let Some(path) = r["path"].as_str().map(|p| p.to_string()) {
            if cfg!(windows) && path.to_lowercase().ends_with(".exe") {
                let missing = llama_missing_files(Path::new(&path), false);
                r["filesOk"] = json!(missing.is_empty());
                r["missingFiles"] = json!(missing);
            }
        }
    }
    r
}

fn detect_llama_server_inner(
    explicit_path: &str,
    model_dir: &str,
    bundled_dir: Option<&str>,
) -> Value {
    if !explicit_path.is_empty() {
        let found = Path::new(explicit_path).exists();
        return json!({
            "found": found, "path": explicit_path,
            "source": if found { "使用者指定" } else { "使用者指定（檔案不存在）" }
        });
    }
    // v12：內建二進位優先（零安裝、版本固定、已驗雜湊）
    if let Some(bundled) = bundled_llama_server_path(bundled_dir) {
        return json!({
            "found": true, "path": bundled.to_string_lossy(), "bundled": true,
            "source": format!("本程式內建（llama.cpp {}）", LLAMA_RUNTIME_VERSION)
        });
    }
    // v11.1：一鍵下載的 runtime 目錄優先於 PATH（版本固定、已驗雜湊）
    if !model_dir.is_empty() {
        let cand = llama_runtime_server_path(Path::new(model_dir));
        if cand.exists() {
            return json!({
                "found": true, "path": cand.to_string_lossy(),
                "source": format!("本程式一鍵下載（llama.cpp {}）", LLAMA_RUNTIME_VERSION)
            });
        }
    }
    let names: &[&str] = if cfg!(windows) {
        &["llama-server.exe", "llama-server"]
    } else {
        &["llama-server"]
    };
    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            for name in names {
                let cand = dir.join(name);
                if cand.exists() {
                    return json!({
                        "found": true, "path": cand.to_string_lossy(), "source": "PATH"
                    });
                }
            }
        }
    }
    json!({ "found": false, "path": "", "source": "" })
}

/* ---------- v11.1 llama-server 一鍵下載/解壓 ---------- */

/// 只解出需要的檔案：llama-server.exe、全部相依 DLL、授權檔。
fn is_runtime_entry(name: &str) -> bool {
    if name.is_empty() || name.contains('/') || name.contains('\\') {
        return false;
    }
    let lower = name.to_lowercase();
    name == "llama-server.exe" || lower.ends_with(".dll") || lower.starts_with("license")
}

/// 最小 ZIP 解壓（中央目錄解析 + flate2 inflate；stored/deflate）。
/// 路徑穿越與非白名單檔案一律跳過。
pub fn extract_runtime_zip(zip_path: &Path, dest_dir: &Path) -> Result<Vec<String>, String> {
    let buf = std::fs::read(zip_path)
        .map_err(|e| format!("讀取下載檔失敗：{}", e))?;
    let u16le = |b: &[u8], off: usize| -> u16 {
        u16::from_le_bytes([b[off], b[off + 1]])
    };
    let u32le = |b: &[u8], off: usize| -> u32 {
        u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
    };
    if buf.len() < 22 {
        return Err("下載檔不是有效的 ZIP（檔案太小），請重新下載。".into());
    }
    let mut eocd: Option<usize> = None;
    let start = buf.len().saturating_sub(22 + 65536);
    for i in (start..=buf.len() - 22).rev() {
        if u32le(&buf, i) == 0x0605_4b50 {
            eocd = Some(i);
            break;
        }
    }
    let eocd = eocd.ok_or("下載檔不是有效的 ZIP（找不到中央目錄），請重新下載。")?;
    let count = u16le(&buf, eocd + 10) as usize;
    let mut off = u32le(&buf, eocd + 16) as usize;
    std::fs::create_dir_all(dest_dir)
        .map_err(|e| format!("建立 runtime 資料夾失敗：{}", e))?;
    let mut extracted: Vec<String> = Vec::new();
    for _ in 0..count {
        if off + 46 > buf.len() || u32le(&buf, off) != 0x0201_4b50 {
            return Err("ZIP 中央目錄損壞，請重新下載 llama-server。".into());
        }
        let method = u16le(&buf, off + 10);
        let comp_size = u32le(&buf, off + 20) as usize;
        let name_len = u16le(&buf, off + 28) as usize;
        let extra_len = u16le(&buf, off + 30) as usize;
        let comment_len = u16le(&buf, off + 32) as usize;
        let local_off = u32le(&buf, off + 42) as usize;
        let name = String::from_utf8_lossy(&buf[off + 46..off + 46 + name_len]).into_owned();
        off += 46 + name_len + extra_len + comment_len;
        if !is_runtime_entry(&name) {
            continue;
        }
        if local_off + 30 > buf.len() || u32le(&buf, local_off) != 0x0403_4b50 {
            return Err(format!(
                "ZIP 本機檔頭損壞（{}），請重新下載 llama-server。",
                name
            ));
        }
        let l_name_len = u16le(&buf, local_off + 26) as usize;
        let l_extra_len = u16le(&buf, local_off + 28) as usize;
        let data_start = local_off + 30 + l_name_len + l_extra_len;
        let comp = &buf[data_start..data_start + comp_size];
        let data: Vec<u8> = match method {
            0 => comp.to_vec(),
            8 => {
                let mut decoder = flate2::read::DeflateDecoder::new(comp);
                let mut out = Vec::new();
                decoder
                    .read_to_end(&mut out)
                    .map_err(|e| format!("解壓 {} 失敗：{}", name, e))?;
                out
            }
            m => {
                return Err(format!(
                    "ZIP 使用不支援的壓縮方式（{}，{}）。",
                    m, name
                ))
            }
        };
        std::fs::write(dest_dir.join(&name), &data)
            .map_err(|e| format!("寫入 {} 失敗（磁碟空間不足？）：{}", name, e))?;
        extracted.push(name);
    }
    if !extracted.iter().any(|n| n == "llama-server.exe") {
        return Err("官方 ZIP 內找不到 llama-server.exe，已停止安裝，請回報此問題。".into());
    }
    extracted.sort();
    Ok(extracted)
}

fn runtime_notice_text(variant: &str) -> String {
    let (asset, url, sha, kind) = if variant == "vulkan" {
        (LLAMA_VULKAN_ASSET, LLAMA_VULKAN_URL, LLAMA_VULKAN_SHA256, "Vulkan GPU")
    } else {
        (LLAMA_RUNTIME_ASSET, LLAMA_RUNTIME_URL, LLAMA_RUNTIME_SHA256, "CPU")
    };
    format!(
        "llama-server 來源與授權\n\
         ======================\n\
         來源：llama.cpp 官方 GitHub Releases（{source}）\n\
         版本：{version}（Windows {kind} x64）\n\
         下載檔：{asset}\n\
         下載 URL：{url}\n\
         SHA-256：{sha}\n\
         授權：MIT License（Copyright (c) 2023-2026 The ggml authors）\n\
         本目錄只保留 llama-server.exe 與相依 DLL；官方包內的\n\
         LICENSE-LLVM-OpenMP 一併保留。MIT 全文見：\n\
         {source}/blob/{version}/LICENSE\n",
        source = LLAMA_RUNTIME_SOURCE,
        version = LLAMA_RUNTIME_VERSION,
        asset = asset, url = url, sha = sha, kind = kind
    )
}

/// opts: {id, dir, url?, sha256?, sizeBytes?}（覆寫僅供測試 mock；
/// 正式路徑固定用 LLAMA_RUNTIME_* 常數）。
/// on_progress 收到 {kind:"llama-runtime", id, received, total, percent, speedBps}
/// 取消：cancel_download(id)。
pub fn install_llama_runtime(
    opts: &Value,
    mut on_progress: impl FnMut(Value),
) -> Result<Value, String> {
    let variant = if get_str(opts, "variant") == "vulkan" { "vulkan" } else { "cpu" };
    // 已內建就不用下載（#98 內建含 GPU）；舊 CPU-only 內建不能冒充 vulkan
    if let Some(bundled) = bundled_llama_server_path(bundled_dir_of(opts)) {
        if variant == "cpu" || server_has_gpu_backend(&bundled) {
            return Ok(json!({
                "path": bundled.to_string_lossy(),
                "runtimeDir": bundled.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default(),
                "version": LLAMA_RUNTIME_VERSION, "variant": variant,
                "extracted": [], "alreadyInstalled": true, "bundled": true
            }));
        }
    }
    let dir = get_str(opts, "dir");
    if dir.is_empty() {
        return Err("尚未指定模型資料夾，無法安裝 llama-server。".into());
    }
    let model_dir = Path::new(dir);
    let runtime_dir = llama_runtime_dir_variant(model_dir, variant);
    let server_path = llama_runtime_server_path_variant(model_dir, variant);
    if server_path.exists() && (variant == "cpu" || server_has_gpu_backend(&server_path)) {
        return Ok(json!({
            "path": server_path.to_string_lossy(),
            "runtimeDir": runtime_dir.to_string_lossy(),
            "version": LLAMA_RUNTIME_VERSION, "variant": variant,
            "extracted": [], "alreadyInstalled": true
        }));
    }
    let url = {
        let u = get_str(opts, "url");
        if u.is_empty() {
            if variant == "vulkan" { LLAMA_VULKAN_URL } else { LLAMA_RUNTIME_URL }
        } else { u }.to_string()
    };
    let expected_sha = {
        let s = get_str(opts, "sha256");
        if s.is_empty() {
            if variant == "vulkan" { LLAMA_VULKAN_SHA256 } else { LLAMA_RUNTIME_SHA256 }
        } else { s }.to_lowercase()
    };
    let id = {
        let v = get_str(opts, "id");
        if v.is_empty() {
            format!(
                "runtime-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            )
        } else {
            v.to_string()
        }
    };
    let zip_part = model_dir
        .join("runtime")
        .join(format!("{}.part", if variant == "vulkan" { LLAMA_VULKAN_ASSET } else { LLAMA_RUNTIME_ASSET }));
    if let Some(parent) = zip_part.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("建立 runtime 資料夾失敗：{}", e))?;
    }
    let cancel_flag = Arc::new(AtomicBool::new(false));
    downloads_registry()
        .lock()
        .unwrap()
        .insert(id.clone(), cancel_flag.clone());
    let result = install_llama_runtime_inner(
        &url,
        &expected_sha,
        opts,
        &id,
        &zip_part,
        &runtime_dir,
        &server_path,
        &cancel_flag,
        &mut on_progress,
    );
    downloads_registry().lock().unwrap().remove(&id);
    result
}

#[allow(clippy::too_many_arguments)]
fn install_llama_runtime_inner(
    url: &str,
    expected_sha: &str,
    opts: &Value,
    id: &str,
    zip_part: &Path,
    runtime_dir: &Path,
    server_path: &Path,
    cancel_flag: &Arc<AtomicBool>,
    on_progress: &mut impl FnMut(Value),
) -> Result<Value, String> {
    use sha2::Digest;
    use std::io::Write;
    let resp = http_get(url, "", None, None).map_err(|e| {
        format!(
            "下載 llama-server 連線失敗（官方來源 {}）：請確認網路連線後再按一次。{}",
            LLAMA_RUNTIME_SOURCE, e
        )
    })?;
    let status = resp.status();
    if !(200..300).contains(&status) {
        return Err(format!(
            "下載 llama-server 失敗（HTTP {}）：官方檔案可能暫時無法取得，\
             請稍後再試，或改用 Ollama / 手動指定 llama-server 路徑。",
            status
        ));
    }
    let mut total: Option<u64> = resp
        .header("content-length")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .or_else(|| opts.get("sizeBytes").and_then(|v| v.as_u64()))
        .or(Some(if get_str(opts, "variant") == "vulkan" { LLAMA_VULKAN_SIZE } else { LLAMA_RUNTIME_SIZE }));
    let mut received: u64 = 0;
    let mut hasher = sha2::Sha256::new();
    let mut out = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(zip_part)
        .map_err(|e| format!("開啟下載暫存檔失敗：{}", e))?;
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 64 * 1024];
    let mut last_emit = Instant::now() - Duration::from_millis(200);
    let mut last_sample_at = Instant::now();
    let mut last_sample_bytes: u64 = 0;
    let mut speed_bps: u64 = 0;
    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            drop(out);
            let _ = std::fs::remove_file(zip_part);
            return Err("llama-server 下載已取消。".into());
        }
        let n = match reader.read(&mut buf) {
            Ok(n) => n,
            Err(e) => {
                drop(out);
                let _ = std::fs::remove_file(zip_part);
                return Err(format!(
                    "下載 llama-server 中斷：{}。請確認網路後再按一次下載。",
                    e
                ));
            }
        };
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        out.write_all(&buf[..n])
            .map_err(|e| format!("寫入下載檔失敗（磁碟空間不足？）：{}", e))?;
        received += n as u64;
        if last_emit.elapsed() >= Duration::from_millis(100) {
            last_emit = Instant::now();
            if last_sample_at.elapsed() >= Duration::from_millis(500) {
                speed_bps = ((received - last_sample_bytes) as f64
                    / last_sample_at.elapsed().as_secs_f64()) as u64;
                last_sample_at = Instant::now();
                last_sample_bytes = received;
            }
            on_progress(json!({
                "kind": "llama-runtime", "id": id,
                "received": received, "total": total,
                "percent": total.map(|t| (received as f64 * 100.0 / t as f64).min(100.0)),
                "speedBps": speed_bps, "resumedFrom": 0
            }));
        }
    }
    out.flush().ok();
    drop(out);
    if total.is_none() {
        total = Some(received);
    }
    let actual_sha: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect();
    if actual_sha != expected_sha {
        let _ = std::fs::remove_file(zip_part);
        return Err(format!(
            "llama-server 下載檔 SHA-256 不符（預期 {}，實際 {}），\
             已刪除下載檔，請重新下載；若仍不符請勿使用。",
            expected_sha, actual_sha
        ));
    }
    on_progress(json!({
        "kind": "llama-runtime", "id": id,
        "received": received, "total": total, "percent": 100.0,
        "speedBps": speed_bps, "resumedFrom": 0
    }));
    // 先解到暫存目錄，成功才換到正式目錄，避免半套 DLL 被誤用
    let staging = PathBuf::from(format!("{}.staging", runtime_dir.to_string_lossy()));
    let _ = std::fs::remove_dir_all(&staging);
    let extracted = match extract_runtime_zip(zip_part, &staging) {
        Ok(list) => {
            let _ = std::fs::write(
                staging.join("llama.cpp-NOTICE.txt"),
                runtime_notice_text(get_str(opts, "variant")),
            );
            list
        }
        Err(e) => {
            let _ = std::fs::remove_dir_all(&staging);
            let _ = std::fs::remove_file(zip_part);
            return Err(format!("解壓 llama-server 失敗：{}", e));
        }
    };
    let _ = std::fs::remove_file(zip_part);
    let _ = std::fs::remove_dir_all(runtime_dir);
    std::fs::rename(&staging, runtime_dir)
        .map_err(|e| format!("安裝 llama-server 失敗（搬移 runtime 目錄）：{}", e))?;
    Ok(json!({
        "path": server_path.to_string_lossy(),
        "runtimeDir": runtime_dir.to_string_lossy(),
        "version": LLAMA_RUNTIME_VERSION,
        "variant": if get_str(opts, "variant") == "vulkan" { "vulkan" } else { "cpu" },
        "url": url, "sha256": actual_sha,
        "extracted": extracted, "alreadyInstalled": false
    }))
}

/* ---------- Ollama ---------- */

fn ollama_base(opts: &Value) -> String {
    let u = get_str(opts, "ollamaUrl");
    if u.is_empty() { OLLAMA_DEFAULT_URL } else { u }
        .trim_end_matches('/')
        .to_string()
}

pub fn probe_ollama(url: &str) -> Value {
    let base = if url.is_empty() { OLLAMA_DEFAULT_URL } else { url }
        .trim_end_matches('/');
    match http_get(
        &format!("{}/api/tags", base),
        "",
        None,
        Some(Duration::from_secs(3)),
    ) {
        Ok(resp) if (200..300).contains(&resp.status()) => {
            let mut text = String::new();
            let _ = resp.into_reader().read_to_string(&mut text);
            let models: Vec<Value> = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|j| j.get("models").and_then(|m| m.as_array()).cloned())
                .unwrap_or_default()
                .iter()
                .filter_map(|m| m.get("name").and_then(|n| n.as_str()).map(|s| json!(s)))
                .collect();
            json!({ "running": true, "url": base, "models": models })
        }
        _ => json!({ "running": false, "url": base, "models": [] }),
    }
}

fn ollama_post(
    url: &str,
    body: &Value,
    timeout: Duration,
) -> Result<ureq::Response, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout(timeout)
        .build();
    match agent
        .post(url)
        .set("Content-Type", "application/json")
        .send_string(&body.to_string())
    {
        Ok(r) => Ok(r),
        Err(ureq::Error::Status(_, r)) => Ok(r),
        Err(ureq::Error::Transport(t)) => Err(t.to_string()),
    }
}

pub fn ollama_pull(
    base_url: &str,
    model: &str,
    id: &str,
    mut on_progress: impl FnMut(Value),
) -> Result<Value, String> {
    let cancel_flag = Arc::new(AtomicBool::new(false));
    downloads_registry()
        .lock()
        .unwrap()
        .insert(id.to_string(), cancel_flag.clone());
    let result = (|| {
        let resp = ollama_post(
            &format!("{}/api/pull", base_url),
            &json!({ "model": model, "stream": true }),
            Duration::from_secs(3600),
        )
        .map_err(|_| {
            format!(
                "連不上本機 Ollama（{}），無法 pull 模型。請確認 Ollama 已安裝並正在執行。",
                base_url
            )
        })?;
        let status = resp.status();
        if !(200..300).contains(&status) {
            return Err(http_error(status, "Ollama pull", "", ""));
        }
        let reader = BufReader::new(resp.into_reader());
        for line in reader.lines() {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err(cancelled_error());
            }
            let line = line.map_err(|e| format!("Ollama pull 中斷：{}", e))?;
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let j: Value = match serde_json::from_str(line) {
                Ok(v) => v,
                Err(_) => continue,
            };
            if let Some(err) = j.get("error").and_then(|v| v.as_str()) {
                return Err(format!("Ollama pull 失敗：{}", err));
            }
            let completed = j.get("completed").and_then(|v| v.as_u64()).unwrap_or(0);
            let total = j.get("total").and_then(|v| v.as_u64());
            on_progress(json!({
                "kind": "ollama-pull", "id": id,
                "status": j.get("status").and_then(|v| v.as_str()).unwrap_or(""),
                "completed": completed, "total": total,
                "percent": total.map(|t| (completed as f64 * 100.0 / t as f64).min(100.0))
            }));
        }
        Ok(json!({ "id": id, "model": model }))
    })();
    downloads_registry().lock().unwrap().remove(id);
    result
}

/* ---------- 推論啟動/停止 ---------- */

struct Inference {
    kind: String,
    model: String,
    model_path: String,
    port: Option<u64>,
    base_url: String,
    server_path: String,
    server_source: String,
    bundled: bool,
    device: String,
    gpu_index: u64,
    gpu_layers: u64,
    gpu_name: String,
    device_note: String,
    mmproj: String,
    dflash: String,
    lora: String,
    pid: Option<u32>,
    started_at: String,
    child: Option<Child>,
    log_tail: Arc<Mutex<String>>,
}

fn inference_slot() -> &'static Mutex<Option<Inference>> {
    static SLOT: OnceLock<Mutex<Option<Inference>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

fn now_string() -> String {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_default()
}

fn status_json(inf: &Inference) -> Value {
    json!({
        "running": true, "kind": inf.kind, "model": inf.model,
        "modelPath": inf.model_path, "port": inf.port, "baseUrl": inf.base_url,
        "serverPath": inf.server_path, "serverSource": inf.server_source,
        "bundled": inf.bundled, "pid": inf.pid, "startedAt": inf.started_at,
        "device": inf.device, "gpuIndex": inf.gpu_index,
        "gpuLayers": inf.gpu_layers, "gpuName": inf.gpu_name,
        "deviceNote": inf.device_note, "mmproj": inf.mmproj, "dflash": inf.dflash, "lora": inf.lora
    })
}

fn llm_prefs_for(kind: &str, model: &str, port: Option<u64>, base_url: &str) -> Value {
    if kind == "llama" {
        json!({
            "llmEngine": "llama",
            "llmLlamaUrl": format!("http://localhost:{}/v1", port.unwrap_or(LLAMA_DEFAULT_PORT)),
            "llmLlamaModel": model
        })
    } else {
        json!({
            "llmEngine": "ollama",
            "llmOllamaUrl": base_url,
            "llmOllamaModel": model
        })
    }
}

pub fn inference_status() -> Value {
    let mut slot = inference_slot().lock().unwrap();
    if let Some(inf) = slot.as_mut() {
        if let Some(child) = inf.child.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                let tail = inf.log_tail.lock().unwrap().clone();
                *slot = None;
                return json!({
                    "running": false, "exited": true,
                    "exitCode": status.code(),
                    "logTail": tail.chars().rev().take(800).collect::<String>()
                        .chars().rev().collect::<String>()
                });
            }
        }
        return status_json(inf);
    }
    json!({ "running": false })
}

pub fn stop_inference() -> Value {
    let prev = inference_slot().lock().unwrap().take();
    match prev {
        None => json!({ "running": false, "stopped": null }),
        Some(mut inf) => {
            if let Some(child) = inf.child.as_mut() {
                let _ = child.kill();
                let _ = child.wait();
            } else if inf.kind == "ollama" {
                let _ = ollama_post(
                    &format!("{}/api/generate", inf.base_url),
                    &json!({ "model": inf.model, "keep_alive": 0 }),
                    Duration::from_secs(5),
                );
            }
            json!({ "running": false, "stopped": inf.kind })
        }
    }
}

fn probe_ok(url: &str, timeout_ms: u64) -> bool {
    match http_get(url, "", None, Some(Duration::from_millis(timeout_ms))) {
        Ok(resp) => (200..300).contains(&resp.status()),
        Err(_) => false,
    }
}

/* ---------- 埠管理（v12，與 JS findFreePort 同規格） ---------- */

fn try_bind_port(port: u16) -> Option<u16> {
    std::net::TcpListener::bind(("127.0.0.1", port))
        .ok()
        .and_then(|l| l.local_addr().ok())
        .map(|a| a.port())
}

/// preferred 可綁就用它；被佔用/None 改由 OS 配空閒埠。
/// strict=true 時被佔用直接 Err（使用者明確要求固定埠）。
/// 綁定檢查與子程序 bind 間有競態，start_llama 另有換埠重試。
pub fn find_free_port(preferred: Option<u64>, strict: bool) -> Result<u64, String> {
    if let Some(want) = preferred.filter(|p| (1024..=65535).contains(p)) {
        if try_bind_port(want as u16) == Some(want as u16) {
            return Ok(want);
        }
        if strict {
            return Err(format!(
                "port {} 已被其他服務佔用，請先關閉它，或改用自動選埠。",
                want
            ));
        }
    } else if strict {
        if let Some(p) = preferred.filter(|p| *p != 0) {
            return Err(format!("port 不合法（需 1024-65535）：{}", p));
        }
    }
    try_bind_port(0)
        .map(|p| p as u64)
        .ok_or_else(|| "找不到可用的本機 port，無法啟動 llama-server。".to_string())
}

pub fn is_port_in_use_log(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("address already in use")
        || lower.contains("failed to bind")
        || lower.contains("eaddrinuse")
        || (lower.contains("bind") && (lower.contains("fail") || lower.contains("error")))
}

pub fn start_inference(
    opts: &Value,
    on_progress: impl FnMut(Value),
) -> Result<Value, String> {
    if get_str(opts, "kind") == "ollama" {
        start_ollama(opts, on_progress)
    } else {
        start_llama(opts)
    }
}

/// llama 啟動失敗（結構化）：退回判斷只看「這次啟動參數有沒有帶
/// --model-draft/draft-mtp/--mmproj/--lora」＋「程序結束或啟動逾時」，
/// 不看 llama-server 輸出文字——無輸出崩潰（stderr 為空）或無輸出
/// 逾時時，錯誤訊息不含任何英文關鍵字，靠關鍵字判斷會漏退回（#138）。
struct LlamaStartError {
    message: String,
    used_draft: bool,
    used_mmproj: bool,
    used_lora: bool,
    exited_or_timed_out: bool,
}
impl From<&str> for LlamaStartError {
    fn from(message: &str) -> Self { LlamaStartError::from(message.to_string()) }
}
impl From<String> for LlamaStartError {
    fn from(message: String) -> Self {
        LlamaStartError { message, used_draft: false, used_mmproj: false, used_lora: false,
            exited_or_timed_out: false }
    }
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum AuxFallback { Draft, Lora, Mmproj }
/// 帶了加速/視覺檔且程序結束或逾時 -> 退回不用該輔助檔重試一次
/// （先加速、後視覺；已退回過的不重複，避免無限重試）。
/// spawn 失敗/缺檔/參數錯誤等非結束/逾時失敗不退回（拿掉輔助檔也沒用）。
fn aux_fallback_for(e: &LlamaStartError, no_dflash: bool, no_mmproj: bool,
    no_lora: bool) -> Option<AuxFallback> {
    if !e.exited_or_timed_out { return None; }
    if e.used_draft && !no_dflash { return Some(AuxFallback::Draft); }
    if e.used_lora && !no_lora { return Some(AuxFallback::Lora); }
    if e.used_mmproj && !no_mmproj { return Some(AuxFallback::Mmproj); }
    None
}

/// 自動修復退回：加速/視覺檔帶入後啟動失敗（結束或逾時，含無輸出）
/// -> 不用加速/純文字重試；自動裝置模式下 GPU/Vulkan 啟動失敗
/// -> CPU 重試。使用者明確選 GPU 時不擅自退回，誠實報錯。
fn start_llama(opts: &Value) -> Result<Value, String> {
    let mut cur = opts.clone();
    let mut notes: Vec<String> = Vec::new();
    let mut force_cpu = false;
    let mut no_mmproj = false;
    let mut no_dflash = false;
    let mut no_lora = false;
    for _ in 0..6 {
        match start_llama_once(&cur) {
            Ok(mut r) => {
                if !notes.is_empty() {
                    let note = notes.join("；");
                    let prev = r["deviceNote"].as_str().unwrap_or("").to_string();
                    r["deviceNote"] = json!(if prev.is_empty() {
                        note.clone()
                    } else {
                        format!("{}；{}", prev, note)
                    });
                    r["fallbackNotes"] = json!(notes);
                    if let Some(inf) = inference_slot().lock().unwrap().as_mut() {
                        inf.device_note = r["deviceNote"].as_str().unwrap_or("").to_string();
                    }
                }
                return Ok(r);
            }
            Err(e) => {
                match aux_fallback_for(&e, no_dflash, no_mmproj, no_lora) {
                    Some(AuxFallback::Draft) => {
                        notes.push("DFlash/MTP 加速輔助檔載入失敗，已自動改為不用加速啟動（主模型正常使用，請確認 dflash 與主模型版本對應）".to_string());
                        no_dflash = true;
                        cur["noDflash"] = json!(true);
                        continue;
                    }
                    Some(AuxFallback::Lora) => {
                        notes.push("LoRA 載入失敗，已自動改為不用 LoRA 啟動（主模型正常使用，請確認 LoRA 與主模型家族/版本對應）".to_string());
                        no_lora = true;
                        cur["noLora"] = json!(true);
                        continue;
                    }
                    Some(AuxFallback::Mmproj) => {
                        notes.push("視覺 mmproj 載入失敗，已自動改以純文字模式啟動（視覺功能不可用，請補下載相容的 mmproj）".to_string());
                        no_mmproj = true;
                        cur["noMmproj"] = json!(true);
                        continue;
                    }
                    None => {}
                }
                let msg = e.message;
                let mode = get_str(&cur, "deviceMode");
                if (mode.is_empty() || mode == "auto")
                    && !force_cpu
                    && msg.contains("執行裝置：GPU")
                {
                    let first = msg.split('。').next().unwrap_or("").to_string();
                    notes.push(format!(
                        "GPU（Vulkan）啟動失敗，已自動改用 CPU 啟動（原錯誤：{}）",
                        first
                    ));
                    force_cpu = true;
                    cur["deviceMode"] = json!("cpu");
                    continue;
                }
                if !notes.is_empty() {
                    return Err(format!("{}（已嘗試自動退回：{}）", msg, notes.join("；")));
                }
                return Err(msg);
            }
        }
    }
    Err("llama-server 啟動失敗（自動退回重試後仍失敗）。".to_string())
}

fn start_llama_once(opts: &Value) -> Result<Value, LlamaStartError> {
    // port 省略/0/"auto" = 自動選空閒埠；給定 port 被佔用自動改埠
    // （strictPort=true 才報錯）。實際埠回在 status.port / llmPrefs。
    let requested_port: Option<u64> = match opts.get("port") {
        None => Some(LLAMA_DEFAULT_PORT),
        Some(v) => v.as_u64().filter(|p| *p > 0),
    };
    let strict_port = opts
        .get("strictPort")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let model_path = get_str(opts, "modelPath").to_string();
    if model_path.is_empty() || !Path::new(&model_path).exists() {
        return Err(format!(
            "找不到模型檔：{}，請先下載模型。",
            if model_path.is_empty() { "（未指定）" } else { &model_path }
        ).into());
    }
    let gpus = detect_gpus();
    let (device, gpu_index, gpu_layers, gpu_name, device_note) =
        resolve_device(opts, &gpus);
    {
        let slot = inference_slot().lock().unwrap();
        if let Some(inf) = slot.as_ref() {
            // 同模型+同裝置已在跑：直接回現況（埠以實際為準）
            if inf.kind == "llama"
                && inf.model_path == model_path
                && inf.device == device
                && (device != "gpu" || (inf.gpu_index == gpu_index
                    && inf.gpu_layers == gpu_layers))
                && !(strict_port && requested_port.is_some() && inf.port != requested_port)
            {
                let mut s = status_json(inf);
                s["llmPrefs"] = llm_prefs_for("llama", &inf.model, inf.port, &inf.base_url);
                return Ok(s);
            }
        }
    }
    let detected = detect_llama_server(
        get_str(opts, "serverPath"),
        get_str(opts, "dir"),
        bundled_dir_of(opts),
    );
    if detected["found"] != json!(true) {
        return Err(
            "找不到 llama-server（內建檔案可能遺失）。請在模型管理面板按「一鍵下載 llama-server」\
             （從 llama.cpp 官方下載，約 30 MB，CPU+GPU），或手動指定路徑，也可以改用 Ollama 啟動。"
                .into(),
        );
    }
    let mut server_path = detected["path"].as_str().unwrap_or("").to_string();
    let mut server_source = detected["source"].as_str().unwrap_or("").to_string();
    let mut bundled = detected["bundled"] == json!(true);
    if device == "gpu" && !server_has_gpu_backend(Path::new(&server_path)) {
        let dir = get_str(opts, "dir");
        let vp = if dir.is_empty() { PathBuf::new() }
            else { llama_runtime_server_path_variant(Path::new(dir), "vulkan") };
        if vp.exists() && server_has_gpu_backend(&vp) {
            server_path = vp.to_string_lossy().into_owned();
            server_source = format!(
                "本程式一鍵下載 Vulkan GPU 版（llama.cpp {}）", LLAMA_RUNTIME_VERSION);
            bundled = false;
        } else {
            return Err(format!(
                "已選 GPU 執行（{}），但目前的 llama-server 是 CPU 版（無 Vulkan/CUDA 後端）。GPU 版已內建於本程式，請清除進階設定自選的舊路徑後再啟動，或把執行裝置改為 CPU。【錯誤詳情】執行裝置：GPU（{}）。",
                gpu_name, gpu_name).into());
        }
    }
    // 啟動前檔案齊全性自我檢查（Windows exe 才檢查 DLL 清單；
    // 缺檔明確報哪個檔）。檢查不過不停止目前執行中的推論。
    if server_path.to_lowercase().ends_with(".exe") {
        let dir = Path::new(&server_path).parent().unwrap_or_else(|| Path::new(""));
        // DLL 清單是 Windows 專屬：只在 Windows 強制（Linux mock exe 不擋）
        if cfg!(windows) {
            let missing =
                llama_missing_files(Path::new(&server_path), device == "gpu");
            if !missing.is_empty() {
                return Err(format!(
                    "llama-server 檔案不齊全，無法啟動（缺少/損壞檔案：{}）。目錄：{}。這通常是安裝/解壓不完整，或防毒軟體隔離了 DLL。請在模型管理按「一鍵下載 llama-server」重新取得完整檔案，或重新安裝本程式後再試。【錯誤詳情】llama-server：{}；執行裝置：{}。",
                    missing.join("、"),
                    dir.display(),
                    server_path,
                    if device == "gpu" {
                        format!("GPU（{}）", gpu_name)
                    } else {
                        "CPU".to_string()
                    }
                ).into());
            }
        }
    }
    stop_inference();
    // 不接受 renderer extraArgs，避免任意命令列參數注入（與 JS 版一致）
    let extra: Vec<String> = Vec::new();
    let health_timeout = opts
        .get("healthTimeoutMs")
        .and_then(|v| v.as_u64())
        .unwrap_or(180_000);
    let poll_ms = opts.get("pollMs").and_then(|v| v.as_u64()).unwrap_or(500);
    let mut port = find_free_port(requested_port, strict_port)?;
    let max_attempts = if strict_port { 1 } else { 3 };
    let mut last_error = String::new();
    for attempt in 1..=max_attempts {
        let base_url = format!("http://127.0.0.1:{}", port);
        // 埠上已有別的服務回應（競態）：非 strict 換空閒埠，不誤連
        if probe_ok(&format!("{}/health", base_url), 500)
            || probe_ok(&format!("{}/v1/models", base_url), 500)
        {
            if strict_port {
                return Err(format!(
                    "port {} 已有其他服務在跑，請先關閉它，或換一個 port 再啟動。",
                    port
                ).into());
            }
            port = find_free_port(None, false)?;
            continue;
        }
        let mut cmd = crate::util::no_window_command(&server_path);
        let mut extra2 = extra.clone();
        extra2.extend(device_args(&device, gpu_index, gpu_layers));
        let no_mmproj = opts.get("noMmproj").and_then(|v| v.as_bool()).unwrap_or(false);
        let no_dflash = opts.get("noDflash").and_then(|v| v.as_bool()).unwrap_or(false);
        let no_lora = opts.get("noLora").and_then(|v| v.as_bool()).unwrap_or(false);
        // #168/#138 使用者自行挑選的視覺/加速檔（前端 auxChoice）；
        // 未挑選不自動配對，不適用者略過並在 deviceNote 明說。
        let mmproj_choice = get_str(opts, "mmprojPath");
        let draft_choice = get_str(opts, "draftPath");
        let lora_choice = get_str(opts, "loraPath");
        let (aux_args, aux_mmproj, aux_dflash, aux_lora, aux_notes) = aux_llama_args(
            &model_path,
            Some(&mmproj_choice),
            Some(&draft_choice),
            Some(&lora_choice),
            no_mmproj,
            no_dflash,
            no_lora,
            device == "gpu",
        );
        extra2.extend(aux_args);
        let args = build_llama_args(&model_path, port, &extra2);
        // 退回判斷依據：這次參數實際帶了什麼（不看輸出文字）
        let used_draft = args.iter().any(|a| a == "--model-draft" || a == "draft-mtp");
        let used_mmproj = args.iter().any(|a| a == "--mmproj");
        let used_lora = args.iter().any(|a| a == "--lora");
        let err_context = format!(
            "llama-server：{}；模型：{}；啟動參數：{}；工作目錄：{}；執行裝置：{}",
            server_path,
            model_path,
            args.join(" "),
            Path::new(&server_path)
                .parent()
                .map(|p| p.display().to_string())
                .unwrap_or_default(),
            if device == "gpu" {
                format!("GPU（{}，Vulkan{}，gpu-layers {}）", gpu_name, gpu_index, gpu_layers)
            } else {
                "CPU".to_string()
            }
        );
        cmd.args(&args);
        // cwd 設在 server 目錄：同目錄 DLL 與 ggml-cpu-* backend 載入最穩
        if let Some(parent) = Path::new(&server_path).parent() {
            if !parent.as_os_str().is_empty() {
                cmd.current_dir(parent);
            }
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| {
            format!(
                "啟動 llama-server 失敗：{}（錯誤種類 {:?}，OS 錯誤碼 {}）。{}【錯誤詳情】{}。",
                e,
                e.kind(),
                e.raw_os_error()
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| "無".to_string()),
                match e.kind() {
                    std::io::ErrorKind::NotFound =>
                        "找不到 llama-server 執行檔（檔案可能遺失或被防毒隔離），請在模型管理按「一鍵下載 llama-server」重新取得後再啟動。",
                    std::io::ErrorKind::PermissionDenied =>
                        "沒有執行權限：檔案可能被防毒軟體封鎖，或位於唯讀/受保護目錄。請把程式移到一般資料夾、將 llama-server.exe 加入防毒允許清單後再試。",
                    _ => "",
                },
                err_context
            )
        })?;
        let pid = child.id();
        let log_tail = Arc::new(Mutex::new(String::new()));
        for stream in [
            child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
            child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
        ]
        .into_iter()
        .flatten()
        {
            let tail = log_tail.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream);
                let mut buf = [0u8; 4096];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let text = String::from_utf8_lossy(&buf[..n]).into_owned();
                            let mut t = tail.lock().unwrap();
                            t.push_str(&text);
                            if t.len() > 4000 {
                                let cut = t.len() - 4000;
                                *t = t[cut..].to_string();
                            }
                        }
                    }
                }
            });
        }
        let deadline = Instant::now() + Duration::from_millis(health_timeout);
        let mut exit_status = None;
        let mut healthy = false;
        loop {
            if let Ok(Some(status)) = child.try_wait() {
                exit_status = Some(status);
                break;
            }
            // /health 載入中回 503、就緒回 200；/v1/models 為備援探測
            if probe_ok(&format!("{}/health", base_url), 1500)
                || probe_ok(&format!("{}/v1/models", base_url), 1500)
            {
                healthy = true;
                break;
            }
            if Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(poll_ms));
        }
        if healthy {
            let model = Path::new(&model_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let inf = Inference {
                kind: "llama".into(),
                model: model.clone(),
                model_path: model_path.clone(),
                port: Some(port),
                base_url: base_url.clone(),
                server_path: server_path.clone(),
                server_source: server_source.clone(),
                bundled,
                device: device.clone(), gpu_index, gpu_layers,
                gpu_name: gpu_name.clone(),
                device_note: format!("{}{}{}{}{}", device_note,
                    if aux_mmproj.is_empty() { String::new() }
                    else { format!("；輔助檔・視覺 mmproj 已配對（{}）", aux_mmproj) },
                    if aux_dflash.is_empty() { String::new() }
                    else { format!("；輔助檔・DFlash/MTP 加速已配對（{}）", aux_dflash) },
                    if aux_lora.is_empty() { String::new() }
                    else { format!("；輔助檔・LoRA 已套用（{}）", aux_lora) },
                    if aux_notes.is_empty() { String::new() }
                    else { format!("；{}", aux_notes.join("；")) }),
                mmproj: aux_mmproj.clone(), dflash: aux_dflash.clone(), lora: aux_lora.clone(),
                pid: Some(pid),
                started_at: now_string(),
                child: Some(child),
                log_tail,
            };
            let mut s = status_json(&inf);
            s["llmPrefs"] = llm_prefs_for("llama", &model, Some(port), &base_url);
            *inference_slot().lock().unwrap() = Some(inf);
            return Ok(s);
        }
        if exit_status.is_some() {
            // exit 可能比 stderr 最後一塊早到，稍等讓輸出收齊再報真因
            std::thread::sleep(Duration::from_millis(200));
        }
        let tail = log_tail.lock().unwrap().clone();
        let tail_disp = if tail.trim().is_empty() {
            "（無）".to_string()
        } else {
            tail.trim()
                .chars()
                .rev()
                .take(800)
                .collect::<String>()
                .chars()
                .rev()
                .collect()
        };
        match exit_status {
            Some(status) => {
                let code = status.code();
                let meaning = code.map(exit_code_meaning).unwrap_or("");
                last_error = format!(
                    "llama-server 已結束（exit code {}）。{}{}。【錯誤詳情】{}。",
                    code.map(format_exit_code)
                        .unwrap_or_else(|| "未知（被訊號終止）".to_string()),
                    if tail.trim().is_empty() {
                        "llama-server 沒有輸出任何訊息（stderr 為空）".to_string()
                    } else {
                        format!("llama-server 輸出（末段）：{}", tail_disp)
                    },
                    if meaning.is_empty() {
                        String::new()
                    } else {
                        format!("。exit code 解讀：{}", meaning)
                    },
                    err_context
                );
                if code == Some(-1073741515) {
                    last_error.push_str(&format!(
                        "若尚未安裝 Microsoft VC++ runtime，請下載安裝官方 Microsoft Visual C++ 2015-2022 x64 Redistributable（{}），安裝完成後重啟本程式再試；若已安裝 x64 版仍失敗，缺的可能是程式內建 DLL（見上方缺檔檢查）或 GPU 驅動的 vulkan-1.dll，請按「複製錯誤詳情」回報。",
                        VC_REDIST_URL
                    ));
                }
                // 埠被搶走（競態）才換埠重試；模型/記憶體等錯誤直接回報
                if attempt < max_attempts && is_port_in_use_log(&tail) {
                    port = find_free_port(None, false)?;
                    continue;
                }
                return Err(LlamaStartError { message: last_error, used_draft,
                    used_mmproj, used_lora, exited_or_timed_out: true });
            }
            None => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(LlamaStartError {
                    message: format!(
                        "llama-server 啟動逾時（模型載入太久或記憶體不足）。輸出（末段）：{}。【錯誤詳情】{}。",
                        tail_disp, err_context),
                    used_draft, used_mmproj, used_lora, exited_or_timed_out: true });
            }
        }
    }
    Err(if last_error.is_empty() {
        "llama-server 啟動失敗（找不到可用 port）。".to_string()
    } else {
        last_error
    }.into())
}

fn start_ollama(
    opts: &Value,
    on_progress: impl FnMut(Value),
) -> Result<Value, String> {
    let base_url = ollama_base(opts);
    let model = get_str(opts, "ollamaModel").trim().to_string();
    if model.is_empty() {
        return Err("尚未填 Ollama 模型名（例如 qwen2.5:7b）。".into());
    }
    {
        let slot = inference_slot().lock().unwrap();
        if let Some(inf) = slot.as_ref() {
            if inf.kind == "ollama" && inf.model == model && inf.base_url == base_url {
                let mut s = status_json(inf);
                s["llmPrefs"] = llm_prefs_for("ollama", &inf.model, None, &inf.base_url);
                return Ok(s);
            }
        }
    }
    let probe = probe_ollama(&base_url);
    if probe["running"] != json!(true) {
        return Err(format!(
            "連不上本機 Ollama（{}）。請確認：1) 已安裝 Ollama（https://ollama.com 下載）；\
             2) Ollama 正在執行（Windows 工作列圖示，或終端機 ollama serve）；\
             3) 端點網址正確。也可以改用 llama-server 啟動已下載的 GGUF 模型。",
            base_url
        ));
    }
    stop_inference();
    let has = probe["models"]
        .as_array()
        .map(|arr| {
            arr.iter().filter_map(|m| m.as_str()).any(|m| {
                m == model
                    || m == format!("{}:latest", model)
                    || m.split(':').next() == Some(model.as_str())
            })
        })
        .unwrap_or(false);
    if !has {
        let id = {
            let v = get_str(opts, "id");
            if v.is_empty() { "pull-1".to_string() } else { v.to_string() }
        };
        ollama_pull(&base_url, &model, &id, on_progress)?;
    }
    let resp = ollama_post(
        &format!("{}/api/generate", base_url),
        &json!({ "model": model, "prompt": "", "stream": false, "keep_alive": "30m" }),
        Duration::from_secs(300),
    )
    .map_err(|e| format!("Ollama 載入模型失敗：{}", e))?;
    if !(200..300).contains(&resp.status()) {
        return Err(http_error(resp.status(), "Ollama 載入模型", "", ""));
    }
    let inf = Inference {
        kind: "ollama".into(),
        model: model.clone(),
        model_path: String::new(),
        port: None,
        base_url: base_url.clone(),
        server_path: String::new(),
        server_source: String::new(),
        bundled: false,
        device: String::new(), gpu_index: 0, gpu_layers: 0,
        gpu_name: String::new(), device_note: String::new(),
        mmproj: String::new(), dflash: String::new(), lora: String::new(),
        pid: None,
        started_at: now_string(),
        child: None,
        log_tail: Arc::new(Mutex::new(String::new())),
    };
    let mut s = status_json(&inf);
    s["llmPrefs"] = llm_prefs_for("ollama", &model, None, &base_url);
    *inference_slot().lock().unwrap() = Some(inf);
    Ok(s)
}

/// 綜合狀態：目前推論 + llama-server 偵測 + Ollama 偵測 + 下載中清單。
/// 電腦規格（推薦模型依 RAM/GPU 顯存/CPU/磁碟判定用）。
/// Windows 走 PowerShell CIM；其他平台讀 /proc + df。失敗欄位 null，不擋推薦。
pub fn parse_system_specs(text: &str) -> Value {
    let mut ram_total: u64 = 0;
    let mut ram_free: u64 = 0;
    let mut cpu_model = String::new();
    let mut cpu_cores: u64 = 0;
    let mut disk_free: u64 = 0;
    let mut disk_total: u64 = 0;
    for line in text.lines() {
        let mut it = line.splitn(2, '|');
        let (k, v) = (it.next().unwrap_or("").trim(), it.next().unwrap_or("").trim());
        match k {
            "ramTotal" => ram_total = v.parse().unwrap_or(0),
            "ramFree" => ram_free = v.parse().unwrap_or(0),
            "cpuModel" => cpu_model = v.to_string(),
            "cpuCores" => cpu_cores = v.parse().unwrap_or(0),
            "diskFree" => disk_free = v.parse().unwrap_or(0),
            "diskTotal" => disk_total = v.parse().unwrap_or(0),
            _ => {}
        }
    }
    let nz = |n: u64| if n > 0 { json!(n) } else { Value::Null };
    json!({
        "ramTotalBytes": nz(ram_total), "ramFreeBytes": nz(ram_free),
        "cpuModel": cpu_model, "cpuCores": cpu_cores,
        "diskFreeBytes": nz(disk_free), "diskTotalBytes": nz(disk_total),
    })
}
pub fn system_specs(dir: &str) -> Value {
    if let Some(v) = hw_mem_cache().lock().unwrap().get("system") { return v.clone(); }
    let cached = load_hw_cache().get("system").cloned();
    if let Some(spec) = cached.filter(|v| v.get("ramTotalBytes").map(|r| !r.is_null()).unwrap_or(false)) {
        hw_mem_cache().lock().unwrap().insert("system".into(), spec.clone());
        return spec;
    }
    let spec = system_specs_uncached(dir);
    if spec.get("ramTotalBytes").map(|r| !r.is_null()).unwrap_or(false) {
        save_hw_cache("system", &spec);
    }
    hw_mem_cache().lock().unwrap().insert("system".into(), spec.clone());
    spec
}
fn system_specs_uncached(dir: &str) -> Value {
    #[cfg(windows)]
    {
        let drive = if dir.len() >= 2 && dir.as_bytes()[1] == b':' {
            &dir[..2]
        } else { "C:" };
        let script = format!(
            "$os=Get-CimInstance Win32_OperatingSystem; $cpu=Get-CimInstance Win32_Processor | Select-Object -First 1; $d=Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='{drive}'\";              'ramTotal|' + $os.TotalVisibleMemorySize*1024; 'ramFree|' + $os.FreePhysicalMemory*1024;              'cpuModel|' + $cpu.Name; 'cpuCores|' + $cpu.NumberOfLogicalProcessors;              'diskFree|' + $d.FreeSpace; 'diskTotal|' + $d.Size");
        if let Ok(out) = crate::util::no_window_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .output()
        {
            return parse_system_specs(&String::from_utf8_lossy(&out.stdout));
        }
        return parse_system_specs("");
    }
    #[cfg(not(windows))]
    {
        let mem = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let kb = |key: &str| -> u64 {
            mem.lines().find(|l| l.starts_with(key))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) * 1024
        };
        let cpu_model = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default()
            .lines().find(|l| l.starts_with("model name"))
            .and_then(|l| l.split(':').nth(1)).unwrap_or("").trim().to_string();
        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0);
        let (mut disk_free, mut disk_total) = (0u64, 0u64);
        let target = if dir.is_empty() { "." } else { dir };
        if let Ok(out) = crate::util::no_window_command("df").args(["-kP", target]).output() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(line) = text.lines().nth(1) {
                let f: Vec<&str> = line.split_whitespace().collect();
                if f.len() >= 4 {
                    disk_total = f[1].parse::<u64>().unwrap_or(0) * 1024;
                    disk_free = f[3].parse::<u64>().unwrap_or(0) * 1024;
                }
            }
        }
        parse_system_specs(&format!(
            "ramTotal|{}\nramFree|{}\ncpuModel|{}\ncpuCores|{}\ndiskFree|{}\ndiskTotal|{}",
            kb("MemTotal"), kb("MemAvailable"), cpu_model, cores, disk_free, disk_total))
    }
}

pub fn full_status(opts: &Value) -> Value {
    json!({
        "inference": inference_status(),
        "llamaServer": detect_llama_server(get_str(opts, "serverPath"), get_str(opts, "dir"), bundled_dir_of(opts)),
        "llamaRuntime": llama_runtime_info(get_str(opts, "dir"), bundled_dir_of(opts)),
        "ollama": probe_ollama(&ollama_base(opts)),
        "gpus": detect_gpus(),
        "system": system_specs(get_str(opts, "dir")),
        "downloads": list_active_downloads(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;

    #[test]
    fn gpu_vram_16gb_not_truncated() {
        let g = parse_gpu_list("NVIDIA GeForce RTX 5070 Ti|17179869184");
        assert_eq!(g[0]["vramBytes"], json!(17179869184u64));
        assert!(GPU_DETECT_SCRIPT.contains("qwMemorySize"));
    }

    /// mock HTTP server：依序處理 requests 次連線，handler 收到
    /// (請求文字) 回傳完整 HTTP 回應字串；回傳 base URL 與請求紀錄。
    fn mock_server<F>(handler: F) -> (String, Arc<Mutex<Vec<String>>>)
    where
        F: Fn(&str) -> String + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let reqs = requests.clone();
        let handler = Arc::new(handler);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = match stream {
                    Ok(s) => s,
                    Err(_) => break,
                };
                let reqs = reqs.clone();
                let handler = handler.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 65536];
                    let mut req = String::new();
                    loop {
                        match stream.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                req.push_str(&String::from_utf8_lossy(&buf[..n]));
                                if let Some(pos) = req.find("\r\n\r\n") {
                                    let headers = req[..pos].to_lowercase();
                                    let want: usize = headers
                                        .lines()
                                        .find_map(|l| l.strip_prefix("content-length:"))
                                        .and_then(|v| v.trim().parse().ok())
                                        .unwrap_or(0);
                                    if req.len() - (pos + 4) >= want {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    let resp = handler(&req);
                    reqs.lock().unwrap().push(req);
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                });
            }
        });
        (format!("http://127.0.0.1:{}", port), requests)
    }

    fn http_json(body: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        )
    }

    #[test]
    fn parse_and_format() {
        let parsed = parse_search_results(&json!([
            {"id": "bartowski/Qwen2.5-7B-Instruct-GGUF", "downloads": 123, "likes": 4,
             "gated": false, "cardData": {"license": "apache-2.0"}},
            {"id": "meta-llama/X-GGUF", "downloads": 1, "likes": 0,
             "gated": "manual", "tags": ["license:llama3.1"]}
        ]));
        assert_eq!(parsed[0]["license"], "apache-2.0");
        assert_eq!(parsed[1]["gated"], "manual");
        assert_eq!(parsed[1]["license"], "llama3.1");

        let files = parse_model_files(&json!({
            "id": "bartowski/Qwen2.5-7B-Instruct-GGUF",
            "cardData": {"license": "apache-2.0"},
            "siblings": [
                {"rfilename": "README.md", "size": 10},
                {"rfilename": "qwen2.5-7b-instruct-q8_0.gguf", "size": 200},
                {"rfilename": "Qwen2.5-7B-Instruct-Q4_K_M.gguf", "size": 100}
            ]
        }));
        assert_eq!(files["files"].as_array().unwrap().len(), 2);
        assert_eq!(files["files"][0]["quant"], "Q4_K_M");

        assert_eq!(format_bytes(Some(4_683_074_240)), "4.4 GB");
        assert!(valid_repo_id("bartowski/Qwen2.5-7B-Instruct-GGUF"));
        assert!(!valid_repo_id("../etc/passwd"));
        assert!(valid_file_name("a/b-q4_k_m.gguf"));
        assert!(!valid_file_name("../x.gguf"));
        assert_eq!(recommended_json().as_array().unwrap().len(), 2);
        assert!(recommended_json()[0]["label"].as_str().unwrap().contains("gemma-4-E2B"));
        assert!(!recommended_json().to_string().contains("Qwen"));
        assert!(!redact_token("hf_abcdefgh12345678", "").contains("abcdefgh"));
    }

    #[test]
    fn search_and_files_via_mock() {
        let (base, requests) = mock_server(|req| {
            if req.starts_with("GET /api/models?") {
                http_json(r#"[{"id":"bartowski/Qwen2.5-7B-Instruct-GGUF","downloads":9,"likes":1,"gated":false,"cardData":{"license":"apache-2.0"}}]"#)
            } else if req.contains("blobs=true") {
                http_json(r#"{"id":"bartowski/Qwen2.5-7B-Instruct-GGUF","gated":false,"cardData":{"license":"apache-2.0"},"siblings":[{"rfilename":"m-q4_k_m.gguf","size":42}]}"#)
            } else {
                "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\n{}".into()
            }
        });
        let found = hf_search(&json!({
            "search": "qwen", "sort": "downloads", "token": "hf_testtoken123",
            "apiBase": base
        }))
        .unwrap();
        assert_eq!(found[0]["id"], "bartowski/Qwen2.5-7B-Instruct-GGUF");
        let reqs = requests.lock().unwrap().clone();
        assert!(reqs[0].contains("filter=gguf"), "{}", reqs[0]);
        assert!(reqs[0].contains("direction=-1"), "{}", reqs[0]);
        assert!(
            reqs[0].to_lowercase().contains("authorization: bearer hf_testtoken123"),
            "未帶 token"
        );
        drop(reqs);
        let detail = hf_files(&json!({
            "repoId": "bartowski/Qwen2.5-7B-Instruct-GGUF", "apiBase": base
        }))
        .unwrap();
        assert_eq!(detail["files"][0]["size"], 42);
    }

    #[test]
    fn download_and_resume() {
        // mock 以字串回應，測試內容用 ASCII 範圍位元組。
        let bytes: Vec<u8> = (0..200 * 1024).map(|i| b'A' + (i % 26) as u8).collect();
        let bytes2 = bytes.clone();
        let (base, requests) = mock_server(move |req| {
            let lower = req.to_lowercase();
            let range_from: Option<usize> = lower
                .lines()
                .find_map(|l| l.strip_prefix("range: bytes="))
                .and_then(|v| v.trim().trim_end_matches('-').parse().ok());
            match range_from {
                Some(start) if start > 0 && start < bytes2.len() => {
                    let slice = &bytes2[start..];
                    format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\n\
                         Content-Range: bytes {}-{}/{}\r\n\r\n{}",
                        slice.len(),
                        start,
                        bytes2.len() - 1,
                        bytes2.len(),
                        String::from_utf8_lossy(slice)
                    )
                }
                _ => format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}",
                    bytes2.len(),
                    String::from_utf8_lossy(&bytes2)
                ),
            }
        });
        let dir = std::env::temp_dir().join(format!("v11-rust-dl-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut progress = Vec::new();
        let r = download_model(
            &json!({
                "id": "dl-rust-1", "repoId": "bartowski/Qwen2.5-7B-Instruct-GGUF",
                "fileName": "m-q4_k_m.gguf", "dir": dir.to_string_lossy(),
                "apiBase": base
            }),
            |p| progress.push(p),
        )
        .unwrap();
        let path = r["path"].as_str().unwrap().to_string();
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert_eq!(progress.last().unwrap()["percent"], 100.0);

        // 續傳：預置 .part 半檔
        let dir2 = std::env::temp_dir().join(format!("v11-rust-resume-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir2);
        let dest = local_model_path(&dir2, "bartowski/Qwen2.5-7B-Instruct-GGUF", "m-q4_k_m.gguf");
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        let half = bytes.len() / 2;
        std::fs::write(format!("{}.part", dest.to_string_lossy()), &bytes[..half]).unwrap();
        let r2 = download_model(
            &json!({
                "id": "dl-rust-2", "repoId": "bartowski/Qwen2.5-7B-Instruct-GGUF",
                "fileName": "m-q4_k_m.gguf", "dir": dir2.to_string_lossy(),
                "apiBase": base
            }),
            |_| {},
        )
        .unwrap();
        assert_eq!(r2["resumedFrom"], half as u64);
        assert_eq!(std::fs::read(&dest).unwrap(), bytes);
        let reqs = requests.lock().unwrap().clone();
        assert!(
            reqs.iter().any(|r| r.to_lowercase().contains(&format!("range: bytes={}-", half))),
            "未送 Range 續傳標頭"
        );

        // wang 要求：主模型在舊單底線資料夾，補下載 mmproj 必須同資料夾
        let dir3 = std::env::temp_dir().join(format!("v124-mmproj-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir3);
        let legacy = dir3.join("unsloth_gemma-4-E2B-it-GGUF");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("gemma-4-E2B-it-UD-IQ2_M.gguf"), b"main").unwrap();
        assert_eq!(
            local_model_path(&dir3, "unsloth/gemma-4-E2B-it-GGUF", "mmproj-f16.gguf"),
            legacy.join("mmproj-f16.gguf")
        );
        assert_eq!(
            dest_dir_path(legacy.to_str().unwrap(), "unsloth/gemma-4-E2B-it-GGUF", "mmproj-f16.gguf")
                .unwrap(),
            Some(legacy.join("mmproj-f16.gguf"))
        );
        assert!(dest_dir_path(
            dir3.join("other_repo").to_str().unwrap(),
            "unsloth/gemma-4-E2B-it-GGUF",
            "mmproj-f16.gguf"
        )
        .is_err());
        let _ = std::fs::remove_dir_all(&dir3);

        let listed = list_local_models(&dir);
        assert_eq!(listed.as_array().unwrap().len(), 1);
        assert_eq!(listed[0]["partial"], false);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&dir2);
    }

    #[test]
    fn ollama_probe_pull_start_stop() {
        let has_model = Arc::new(AtomicBool::new(false));
        let has = has_model.clone();
        let (base, requests) = mock_server(move |req| {
            if req.contains("/api/tags") {
                if has.load(Ordering::SeqCst) {
                    http_json(r#"{"models":[{"name":"qwen2.5:7b"}]}"#)
                } else {
                    http_json(r#"{"models":[]}"#)
                }
            } else if req.contains("/api/pull") {
                has.store(true, Ordering::SeqCst);
                let body = "{\"status\":\"downloading\",\"completed\":50,\"total\":100}\n\
                            {\"status\":\"success\"}\n";
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\n\r\n{}",
                    body.len(),
                    body
                )
            } else if req.contains("/api/generate") {
                http_json(r#"{"done":true}"#)
            } else {
                "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\n\r\n{}".into()
            }
        });
        let probe = probe_ollama(&base);
        assert_eq!(probe["running"], true);
        let mut progress = Vec::new();
        let started = start_inference(
            &json!({
                "kind": "ollama", "ollamaModel": "qwen2.5:7b",
                "ollamaUrl": base, "id": "pull-rust-1"
            }),
            |p| progress.push(p),
        )
        .unwrap();
        assert_eq!(started["llmPrefs"]["llmEngine"], "ollama");
        assert_eq!(started["llmPrefs"]["llmOllamaModel"], "qwen2.5:7b");
        assert!(progress.iter().any(|p| p["percent"] == 50.0));
        assert_eq!(inference_status()["running"], true);
        let stopped = stop_inference();
        assert_eq!(stopped["stopped"], "ollama");
        let reqs = requests.lock().unwrap().clone();
        assert!(reqs.iter().any(|r| r.contains("/api/pull")));
        assert!(reqs.iter().any(|r| r.contains("\"keep_alive\":0")));
    }

    #[test]
    fn llama_detect_and_missing() {
        let missing = detect_llama_server("/no/such/llama-server", "", Some(""));
        assert_eq!(missing["found"], false);
        let err = start_inference(
            &json!({
                "kind": "llama", "modelPath": "/no/such/model.gguf",
                "serverPath": "/no/such/llama-server"
            }),
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("找不到模型檔"), "{}", err);
    }

    /// v11.1：缺失 → mock 官方 zip 下載（SHA 驗證）→ 解壓白名單 →
    /// runtime 路徑偵測 → 啟動指令組裝。不執行真 llama-server。
    #[test]
    fn llama_runtime_install_mock() {
        use sha2::Digest;
        use std::io::Write as _;
        // 以 deflate 建 mock 官方 zip（含應排除的 exe 與路徑穿越）
        fn make_zip(entries: &[(&str, &str)]) -> Vec<u8> {
            let mut out: Vec<u8> = Vec::new();
            let mut centrals: Vec<u8> = Vec::new();
            for (name, text) in entries {
                let offset = out.len() as u32;
                let mut enc =
                    flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
                enc.write_all(text.as_bytes()).unwrap();
                let comp = enc.finish().unwrap();
                let mut local = vec![0u8; 30];
                local[0..4].copy_from_slice(&0x0403_4b50u32.to_le_bytes());
                local[8..10].copy_from_slice(&8u16.to_le_bytes());
                local[18..22].copy_from_slice(&(comp.len() as u32).to_le_bytes());
                local[22..26].copy_from_slice(&(text.len() as u32).to_le_bytes());
                local[26..28].copy_from_slice(&(name.len() as u16).to_le_bytes());
                out.extend_from_slice(&local);
                out.extend_from_slice(name.as_bytes());
                out.extend_from_slice(&comp);
                let mut central = vec![0u8; 46];
                central[0..4].copy_from_slice(&0x0201_4b50u32.to_le_bytes());
                central[10..12].copy_from_slice(&8u16.to_le_bytes());
                central[20..24].copy_from_slice(&(comp.len() as u32).to_le_bytes());
                central[24..28].copy_from_slice(&(text.len() as u32).to_le_bytes());
                central[28..30].copy_from_slice(&(name.len() as u16).to_le_bytes());
                central[42..46].copy_from_slice(&offset.to_le_bytes());
                centrals.extend_from_slice(&central);
                centrals.extend_from_slice(name.as_bytes());
            }
            let central_start = out.len() as u32;
            let central_size = centrals.len() as u32;
            out.extend_from_slice(&centrals);
            let mut eocd = vec![0u8; 22];
            eocd[0..4].copy_from_slice(&0x0605_4b50u32.to_le_bytes());
            eocd[8..10].copy_from_slice(&(entries.len() as u16).to_le_bytes());
            eocd[10..12].copy_from_slice(&(entries.len() as u16).to_le_bytes());
            eocd[12..16].copy_from_slice(&central_size.to_le_bytes());
            eocd[16..20].copy_from_slice(&central_start.to_le_bytes());
            out.extend_from_slice(&eocd);
            out
        }
        let zip = make_zip(&[
            ("llama-server.exe", "MZ-fake-server"),
            ("llama-server-impl.dll", "impl"),
            ("llama.dll", "llama"),
            ("ggml.dll", "ggml"),
            ("LICENSE-LLVM-OpenMP", "license text"),
            ("llama-cli.exe", "should-not-extract"),
            ("../evil.dll", "should-not-extract"),
        ]);
        let sha: String = sha2::Sha256::digest(&zip)
            .iter()
            .map(|b| format!("{:02x}", b))
            .collect();
        // 二進位 mock server（既有 mock_server 只回字串）
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let zip_clone = zip.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = match stream {
                    Ok(s) => s,
                    Err(_) => break,
                };
                let body = zip_clone.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    let _ = stream.read(&mut buf);
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(head.as_bytes());
                    let _ = stream.write_all(&body);
                    let _ = stream.flush();
                });
            }
        });
        let url = format!("http://127.0.0.1:{}/llama.zip", port);
        let dir = std::env::temp_dir().join(format!("v11.1-rust-runtime-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir_s = dir.to_string_lossy().into_owned();

        // 缺失偵測
        assert_eq!(detect_llama_server("", &dir_s, Some(""))["found"], false);
        assert_eq!(llama_runtime_info(&dir_s, Some(""))["installed"], false);
        assert_eq!(llama_runtime_info(&dir_s, Some(""))["version"], "b13642");
        assert_eq!(llama_runtime_info(&dir_s, Some(""))["license"], "MIT");

        // SHA 不符 → 中文錯誤、不留半套
        let err = install_llama_runtime(
            &json!({ "id": "rt-bad", "dir": dir_s, "url": url,
                     "sha256": "0".repeat(64), "sizeBytes": zip.len() }),
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("SHA-256 不符"), "{}", err);
        assert!(!llama_runtime_server_path(&dir).exists());

        // 正常下載 → 解壓 → 路徑
        let mut progress = Vec::new();
        let installed = install_llama_runtime(
            &json!({ "id": "rt-1", "dir": dir_s, "url": url,
                     "sha256": sha, "sizeBytes": zip.len() }),
            |p| progress.push(p),
        )
        .unwrap();
        let server_path = llama_runtime_server_path(&dir);
        assert_eq!(installed["path"], server_path.to_string_lossy().as_ref());
        assert!(server_path.exists());
        let extracted: Vec<&str> = installed["extracted"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(extracted.contains(&"llama-server.exe"));
        assert!(extracted.contains(&"llama-server-impl.dll"));
        assert!(extracted.contains(&"LICENSE-LLVM-OpenMP"));
        assert!(!extracted.contains(&"llama-cli.exe"));
        assert!(!llama_runtime_dir(&dir).join("llama-cli.exe").exists());
        let notice =
            std::fs::read_to_string(llama_runtime_dir(&dir).join("llama.cpp-NOTICE.txt"))
                .unwrap();
        assert!(notice.contains("ggml-org/llama.cpp") && notice.contains("MIT"));
        assert!(notice.contains(LLAMA_RUNTIME_SHA256));
        assert!(progress
            .iter()
            .any(|p| p["kind"] == "llama-runtime" && p["percent"] == 100.0));
        let detected = detect_llama_server("", &dir_s, Some(""));
        assert_eq!(detected["found"], true);
        assert_eq!(detected["path"], server_path.to_string_lossy().as_ref());
        assert!(detected["source"].as_str().unwrap().contains("一鍵下載"));
        // 重複安裝
        let again = install_llama_runtime(
            &json!({ "id": "rt-2", "dir": dir_s, "url": url, "sha256": sha }),
            |_| {},
        )
        .unwrap();
        assert_eq!(again["alreadyInstalled"], true);
        // 啟動指令組裝
        assert_eq!(
            build_llama_args("C:\\models\\m.gguf", 18080, &[]),
            vec!["--model", "C:\\models\\m.gguf", "--host", "127.0.0.1", "--port", "18080"]
        );
        // #168/#138 輔助檔使用者自行挑選，不自動配對（Rust 與 JS 同規格）
        let aux_dir = std::env::temp_dir().join(format!("aux-pair-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&aux_dir);
        std::fs::create_dir_all(&aux_dir).unwrap();
        let write_big = |name: &str| {
            let f = std::fs::File::create(aux_dir.join(name)).unwrap();
            f.set_len(60 * 1024 * 1024).unwrap();
        };
        for n in ["m-Q4_K_M.gguf", "mmproj-m-Q4_K_M.gguf",
                  "dflash-m-Q4_K_M.gguf", "mtp-m-Q4_K_M.gguf",
                  "dflash-gemma4-E2B-Q4_K_M.gguf"] {
            write_big(n);
        }
        let main = aux_dir.join("m-Q4_K_M.gguf").to_string_lossy().to_string();
        // 未挑選：同資料夾有輔助檔也不帶入
        let (args, mm, draft, lora, _) = aux_llama_args(&main, None, None, None, false, false, false, true);
        assert!(mm.is_empty() && draft.is_empty() && lora.is_empty() && args.is_empty(),
            "未挑選不自動配對: {:?}", args);
        // 挑選適用者才帶入
        let mm_path = aux_dir.join("mmproj-m-Q4_K_M.gguf").to_string_lossy().to_string();
        let draft_path = aux_dir.join("dflash-m-Q4_K_M.gguf").to_string_lossy().to_string();
        std::fs::write(aux_dir.join("m-LoRA.gguf"), b"lora").unwrap();
        let lora_path = aux_dir.join("m-LoRA.gguf").to_string_lossy().to_string();
        let (args, mm, draft, lora, _) = aux_llama_args(
            &main, Some(&mm_path), Some(&draft_path), Some(&lora_path),
            false, false, false, true);
        assert_eq!(mm, "mmproj-m-Q4_K_M.gguf");
        assert_eq!(draft, "dflash-m-Q4_K_M.gguf");
        assert_eq!(lora, "m-LoRA.gguf");
        let joined = args.join(" ");
        assert!(joined.contains("--mmproj") && joined.contains("--model-draft")
            && joined.contains("--spec-type draft-dflash")
            && joined.contains("--spec-draft-ngl 999")
            && joined.contains("--lora"), "{}", joined);
        // LoRA 未挑選不自動套用；no_lora（載入失敗退回）覆蓋挑選
        let (args_no_lora, _, _, lora_no, _) = aux_llama_args(
            &main, None, None, Some(&lora_path), false, false, true, true);
        assert!(lora_no.is_empty() && !args_no_lora.join(" ").contains("--lora"));
        assert!(is_lora_name("Muse-Glimmer-1.5-30B-LoRA.gguf")
            && is_aux_model_name("Muse-Glimmer-1.5-30B-LoRA.gguf"));
        assert_eq!(aux_family_key("Muse-Glimmer-1.5-30B-LoRA.gguf"),
            "muse-glimmer-1.5-30b");
        // 單一輔助檔刪除：只刪 LoRA，不刪主模型/mmproj；拒絕 auxOnly 刪主模型
        let deleted = delete_model_files(&aux_dir, &aux_dir.join("m-LoRA.gguf"), true).unwrap();
        assert_eq!(deleted.len(), 1);
        assert!(!aux_dir.join("m-LoRA.gguf").exists()
            && aux_dir.join("m-Q4_K_M.gguf").exists()
            && aux_dir.join("mmproj-m-Q4_K_M.gguf").exists());
        assert!(delete_model_files(&aux_dir, &aux_dir.join("m-Q4_K_M.gguf"), true).is_err());
        assert!(aux_dir.join("m-Q4_K_M.gguf").exists());
        // 挑選異家族加速檔：略過並說明，不弄壞啟動
        let bad_path = aux_dir.join("dflash-gemma4-E2B-Q4_K_M.gguf")
            .to_string_lossy().to_string();
        let (args2, _, draft2, _, notes2) = aux_llama_args(
            &main, None, Some(&bad_path), None, false, false, false, false);
        assert!(draft2.is_empty() && !args2.join(" ").contains("--model-draft"));
        assert!(notes2.join(" ").contains("已略過不適用的加速檔"), "{:?}", notes2);
        // wang 情境：主模型 UD-IQ2_XXS，未挑選不自動配 dflash；
        // 同家族 dflash（量化不同）挑選後可帶入，載入失敗由退回機制停用
        assert_eq!(aux_family_key("Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf"),
            "muse-glimmer-1.5-30b");
        assert_eq!(aux_family_key("dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf"),
            "muse-glimmer-1.5-30b");
        write_big("Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf");
        write_big("dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf");
        let wang_main = aux_dir.join("Muse-Glimmer-1.5-30B-UD-IQ2_XXS.gguf")
            .to_string_lossy().to_string();
        let (args_w, _, draft_w, _, _) =
            aux_llama_args(&wang_main, None, None, None, false, false, false, true);
        assert!(draft_w.is_empty() && args_w.is_empty(),
            "wang 情境未挑選不得自動配加速檔: {:?}", args_w);
        let wang_draft = aux_dir.join("dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf")
            .to_string_lossy().to_string();
        let (_, _, draft_w2, _, _) = aux_llama_args(
            &wang_main, None, Some(&wang_draft), None, false, false, false, true);
        assert_eq!(draft_w2, "dflash-Muse-Glimmer-1.5-30B-Q4_K_M.gguf");
        // no_dflash（載入失敗退回）覆蓋挑選
        let (args_w3, _, draft_w3, _, _) = aux_llama_args(
            &wang_main, None, Some(&wang_draft), None, false, true, false, true);
        assert!(draft_w3.is_empty() && args_w3.is_empty());
        assert!(is_aux_model_name("mtp-m-Q4_K_M.gguf"));
        assert!(!is_aux_model_name("m-MTP-Q4_K_M.gguf") && has_builtin_mtp("m-MTP-Q4_K_M.gguf"));
        let builtin = aux_dir.join("m-MTP-Q4_K_M.gguf");
        std::fs::write(&builtin, b"x").unwrap();
        // 內建 MTP 也要使用者挑選才啟用
        let (args3, _, draft3, _, _) = aux_llama_args(
            builtin.to_str().unwrap(), None, None, None, false, false, false, false);
        assert!(draft3.is_empty() && args3.is_empty(), "內建 MTP 未挑選不啟用");
        let (args4, _, draft4, _, _) = aux_llama_args(
            builtin.to_str().unwrap(), None, Some("__builtin__"), None,
            false, false, false, false);
        assert_eq!(draft4, "內建 MTP");
        assert!(args4.join(" ").contains("--spec-type draft-mtp"));
        let _ = std::fs::remove_dir_all(&aux_dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// v12：埠管理（偏好可用/被佔用改埠/strict 報錯/自動）與 log 判斷。
    #[test]
    fn find_free_port_cases() {
        let auto = find_free_port(None, false).unwrap();
        assert!(auto >= 1024);
        assert_eq!(find_free_port(Some(auto), false).unwrap(), auto);
        let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
        let occupied = blocker.local_addr().unwrap().port() as u64;
        let changed = find_free_port(Some(occupied), false).unwrap();
        assert_ne!(changed, occupied);
        let err = find_free_port(Some(occupied), true).unwrap_err();
        assert!(err.contains("已被其他服務佔用"), "{}", err);
        assert!(is_port_in_use_log("failed to bind: Address already in use"));
        assert!(!is_port_in_use_log("out of memory"));
    }

    /// v12：內建偵測優先序 + runtime info + install 短路（不下載）。
    #[test]
    fn bundled_detect_and_install_short_circuit() {
        let dir = std::env::temp_dir().join(format!("v12-rust-bundled-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let bundled_dir = dir.join("bundled");
        std::fs::create_dir_all(&bundled_dir).unwrap();
        std::fs::write(bundled_dir.join("llama-server.exe"), b"mock").unwrap();
        let model_dir = dir.join("models");
        let runtime_exe = llama_runtime_server_path(&model_dir);
        std::fs::create_dir_all(runtime_exe.parent().unwrap()).unwrap();
        std::fs::write(&runtime_exe, b"downloaded").unwrap();
        let bundled_s = bundled_dir.to_string_lossy().into_owned();
        let model_s = model_dir.to_string_lossy().into_owned();

        let det = detect_llama_server("", &model_s, Some(&bundled_s));
        assert_eq!(det["found"], true);
        assert_eq!(det["bundled"], true);
        assert!(det["source"].as_str().unwrap().contains("內建"));
        let det2 = detect_llama_server("", &model_s, Some(""));
        assert_eq!(det2["path"], runtime_exe.to_string_lossy().as_ref());
        let info = llama_runtime_info(&model_s, Some(&bundled_s));
        assert_eq!(info["installed"], true);
        assert_eq!(info["bundled"], true);
        // 已內建：install 直接成功（url 指向不可達也不下載）
        let installed = install_llama_runtime(
            &json!({
                "id": "rt-bundled", "dir": model_s, "bundledDir": bundled_s,
                "url": "http://127.0.0.1:1/nope.zip"
            }),
            |_| {},
        )
        .unwrap();
        assert_eq!(installed["alreadyInstalled"], true);
        assert_eq!(installed["bundled"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// v12：mock llama-server（python script 當內建 exe）啟動/健康/
    /// 偏好埠被佔用自動改埠/llmPrefs/停止後埠釋放。
    #[cfg(unix)]
    #[test]
    fn bundled_llama_start_stop_mock() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("v12-rust-start-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let bundled_dir = dir.join("bundled");
        std::fs::create_dir_all(&bundled_dir).unwrap();
        let script = r#"#!/usr/bin/env python3
import sys, json, time
from http.server import BaseHTTPRequestHandler, HTTPServer
# #138 無輸出退回情境：帶加速檔直接無輸出結束；帶視覺檔無輸出卡住（逾時）
if '--model-draft' in sys.argv: sys.exit(1)
if '--mmproj' in sys.argv: time.sleep(30)
port = int(sys.argv[sys.argv.index('--port') + 1])
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        body = json.dumps({"status": "ok"}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
HTTPServer(('127.0.0.1', port), H).serve_forever()
"#;
        let exe = bundled_dir.join("llama-server.exe");
        std::fs::write(&exe, script).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        let model_path = dir.join("mock-q4_k_m.gguf");
        std::fs::write(&model_path, b"GGUF-mock").unwrap();

        let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
        let occupied = blocker.local_addr().unwrap().port() as u64;
        let started = start_inference(
            &json!({
                "kind": "llama",
                "modelPath": model_path.to_string_lossy(),
                "bundledDir": bundled_dir.to_string_lossy(),
                "dir": dir.join("models").to_string_lossy(),
                "port": occupied, "pollMs": 50, "healthTimeoutMs": 15000
            }),
            |_| {},
        )
        .unwrap();
        assert_eq!(started["running"], true);
        assert_eq!(started["bundled"], true);
        let port = started["port"].as_u64().unwrap();
        assert_ne!(port, occupied);
        assert_eq!(
            started["llmPrefs"]["llmLlamaUrl"],
            format!("http://localhost:{}/v1", port)
        );
        assert_eq!(inference_status()["running"], true);
        let stopped = stop_inference();
        assert_eq!(stopped["stopped"], "llama");
        assert_eq!(inference_status()["running"], false);
        // 停止後埠釋放
        assert!(TcpListener::bind(("127.0.0.1", port as u16)).is_ok());
        drop(blocker);
        // #138 無輸出退回（真路徑）：帶 --model-draft 無輸出結束 ->
        // 退回不用加速；仍帶 --mmproj 無輸出卡住逾時 -> 退回純文字；
        // 第三次無輔助檔正常啟動。舊版靠英文關鍵字判斷，兩次都漏退回。
        let draft_path = dir.join("dflash-mock-Q4_K_M.gguf");
        std::fs::File::create(&draft_path).unwrap()
            .set_len(60 * 1024 * 1024).unwrap();
        let mmproj_path = dir.join("mmproj-mock-f16.gguf");
        std::fs::write(&mmproj_path, b"mmproj-mock").unwrap();
        let started2 = start_inference(
            &json!({
                "kind": "llama", "deviceMode": "cpu",
                "modelPath": model_path.to_string_lossy(),
                "bundledDir": bundled_dir.to_string_lossy(),
                "dir": dir.join("models").to_string_lossy(),
                "draftPath": draft_path.to_string_lossy(),
                "mmprojPath": mmproj_path.to_string_lossy(),
                "port": 0, "pollMs": 50, "healthTimeoutMs": 2500
            }),
            |_| {},
        )
        .unwrap();
        assert_eq!(started2["running"], true);
        assert_eq!(started2["mmproj"], "");
        assert_eq!(started2["dflash"], "");
        let notes = started2["fallbackNotes"].as_array().unwrap();
        assert_eq!(notes.len(), 2, "{:?}", started2);
        assert!(notes[0].as_str().unwrap().contains("不用加速"), "{:?}", notes);
        assert!(notes[1].as_str().unwrap().contains("純文字"), "{:?}", notes);
        assert!(started2["deviceNote"].as_str().unwrap().contains("不用加速"));
        assert_eq!(stop_inference()["stopped"], "llama");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// #138 退回判斷：只看參數帶了什麼＋結束/逾時，不看輸出文字。
    #[test]
    fn aux_fallback_no_output_cases() {
        let mk = |used_draft, used_mmproj, used_lora, exited_or_timed_out| LlamaStartError {
            // 無輸出錯誤訊息：不含 dflash/mmproj/load 等任何英文關鍵字
            message: "llama-server 已結束。llama-server 沒有輸出任何訊息（stderr 為空）"
                .to_string(),
            used_draft, used_mmproj, used_lora, exited_or_timed_out,
        };
        // 加速檔無輸出結束 / 視覺檔無輸出逾時（同一 exited_or_timed_out 標記）
        assert_eq!(aux_fallback_for(&mk(true, false, false, true), false, false, false),
            Some(AuxFallback::Draft));
        assert_eq!(aux_fallback_for(&mk(false, true, false, true), false, false, false),
            Some(AuxFallback::Mmproj));
        // 兩者都帶：先退加速，下一輪（no_dflash）再退視覺
        assert_eq!(aux_fallback_for(&mk(true, true, true, true), false, false, false),
            Some(AuxFallback::Draft));
        assert_eq!(aux_fallback_for(&mk(false, true, true, true), true, false, false),
            Some(AuxFallback::Lora));
        assert_eq!(aux_fallback_for(&mk(false, true, false, true), true, false, true),
            Some(AuxFallback::Mmproj));
        // 已退回過不重複；沒帶輔助檔不退回
        assert_eq!(aux_fallback_for(&mk(true, false, false, true), true, false, false), None);
        assert_eq!(aux_fallback_for(&mk(false, true, false, true), false, true, false), None);
        assert_eq!(aux_fallback_for(&mk(false, false, false, true), false, false, false), None);
        // spawn 失敗/缺檔等非結束/逾時：不退回（拿掉輔助檔也沒用）
        assert_eq!(aux_fallback_for(&mk(true, true, true, false), false, false, false), None);
    }

    #[test]
    fn llama_files_check_and_exit_meaning() {
        // 缺檔檢查：只有 exe 時核心 DLL 與 cpu backend 都要報出
        let dir = std::env::temp_dir().join(format!("llama-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("llama-server.exe");
        std::fs::write(&exe, b"MZ-fake").unwrap();
        let missing = llama_missing_files(&exe, false);
        assert!(missing.iter().any(|m| m == "llama-server-impl.dll"), "{:?}", missing);
        assert!(missing.iter().any(|m| m.contains("ggml-cpu-")), "{:?}", missing);
        // 補齊後通過；require_vulkan 時缺 ggml-vulkan.dll 要報
        for f in LLAMA_CORE_FILES {
            std::fs::write(dir.join(f), b"dll").unwrap();
        }
        std::fs::write(dir.join("ggml-cpu-x64.dll"), b"dll").unwrap();
        assert!(llama_missing_files(&exe, false).is_empty());
        assert!(llama_missing_files(&exe, true)
            .iter()
            .any(|m| m == "ggml-vulkan.dll"));
        // exit code 格式與解讀
        assert_eq!(format_exit_code(-1073741515), "-1073741515（0xC0000135）");
        assert!(exit_code_meaning(-1073741515).contains("找不到 DLL"));
        assert_eq!(exit_code_meaning(1), "");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 手動驗證：LLAMA_RUNTIME_ZIP=/tmp/llama-b13642-bin-win-vulkan-x64.zip
    /// cargo test -- --ignored real_official_zip_extract
    #[test]
    #[ignore]
    fn real_official_zip_extract() {
        let zip = std::env::var("LLAMA_RUNTIME_ZIP").expect("set LLAMA_RUNTIME_ZIP");
        let dir = std::env::temp_dir().join(format!("v11.1-real-zip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let extracted = extract_runtime_zip(Path::new(&zip), &dir).unwrap();
        println!("extracted {} files: {:?}", extracted.len(), extracted);
        assert!(extracted.iter().any(|n| n == "llama-server.exe"));
        assert!(extracted.iter().any(|n| n == "llama-server-impl.dll"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
