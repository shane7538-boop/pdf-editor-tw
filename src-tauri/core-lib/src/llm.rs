//! LLM 兩引擎 HTTP 串接（Rust 版，與 src/llm-core.js / llm-node.js 同規格）。
//!
//! - engine "api"：OpenAI 相容 API，POST {base}/chat/completions，
//!   Authorization: Bearer <使用者自填金鑰>，SSE 串流。
//! - engine "ollama"：本機 Ollama，POST {url}/api/chat，NDJSON 串流。
//! 金鑰只存本機設定、只放標頭，不寫 log、不出現在錯誤訊息
//! （redact_key 保底遮罩）。ureq + rustls 同時支援 http/https。

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

/// #28 使用者停止生成時的錯誤標記（與 llm-core.js CHAT_ABORTED_CODE 同值）。
/// Tauri command 收到此標記回 {aborted:true}，前端與一般失敗區分。
pub const CHAT_ABORTED: &str = "chat-aborted";

#[derive(Clone, Debug)]
pub struct LlmConfig {
    pub engine: String, // "api" | "ollama"
    pub api_base_url: String,
    pub api_key: String,
    pub api_model: String,
    pub ollama_url: String,
    pub ollama_model: String,
    pub llama_url: String,
    pub llama_model: String,
    pub stream: bool,
    /// #138 結構化任務的思考強度（空=不送，維持模型預設）
    pub reasoning_effort: String,
    pub max_tokens: u32,
}

fn get_str(v: &Value, plain: &str, pref: &str, default: &str) -> String {
    v.get(pref)
        .or_else(|| v.get(plain))
        .and_then(|x| x.as_str())
        .unwrap_or(default)
        .trim()
        .to_string()
}

/// 從前端傳入的設定物件正規化（接受 llm* 偏好欄位名或 plain 欄位名）。
pub fn normalize_config(v: &Value) -> LlmConfig {
    let engine_raw = get_str(v, "engine", "llmEngine", "ollama");
    let stream = v
        .get("llmStream")
        .or_else(|| v.get("stream"))
        .and_then(|x| x.as_bool())
        .unwrap_or(true);
    LlmConfig {
        engine: if engine_raw == "api" || engine_raw == "llama" { engine_raw } else { "ollama".into() },
        api_base_url: get_str(v, "apiBaseUrl", "llmApiBaseUrl", "https://api.openai.com/v1")
            .trim_end_matches('/')
            .to_string(),
        api_key: get_str(v, "apiKey", "llmApiKey", ""),
        api_model: get_str(v, "apiModel", "llmApiModel", ""),
        ollama_url: get_str(v, "ollamaUrl", "llmOllamaUrl", "http://localhost:11434")
            .trim_end_matches('/')
            .to_string(),
        ollama_model: get_str(v, "ollamaModel", "llmOllamaModel", ""),
        llama_url: get_str(v, "llamaUrl", "llmLlamaUrl", "http://localhost:8080/v1").trim_end_matches('/').to_string(),
        llama_model: get_str(v, "llamaModel", "llmLlamaModel", ""),
        stream,
        reasoning_effort: {
            let e = get_str(v, "reasoningEffort", "llmReasoningEffort", "").to_lowercase();
            if ["none", "low", "medium", "high", "xhigh"].contains(&e.as_str()) { e } else { String::new() }
        },
        max_tokens: v.get("llmMaxTokens").or_else(|| v.get("maxTokens"))
            .and_then(|x| x.as_u64()).unwrap_or(0).min(32768) as u32,
    }
}

/// 設定不完整回中文錯誤訊息；完整回 None（與 llm-core.js validateConfig 同文案）。
pub fn validate_config(cfg: &LlmConfig) -> Option<String> {
    if cfg.engine == "api" {
        if cfg.api_base_url.is_empty() {
            return Some("尚未填 API base URL。請到「偏好設定 → AI / LLM」填寫（例如 https://api.openai.com/v1）。".into());
        }
        if !cfg.api_base_url.starts_with("http://") && !cfg.api_base_url.starts_with("https://") {
            return Some("API base URL 格式不對，需以 http:// 或 https:// 開頭。".into());
        }
        if cfg.api_model.is_empty() {
            return Some("尚未填 API 模型名。請到「偏好設定 → AI / LLM」填寫服務商提供的模型名稱。".into());
        }
        let local = cfg.api_base_url.contains("://localhost")
            || cfg.api_base_url.contains("://127.0.0.1");
        if cfg.api_key.is_empty() && !local {
            return Some("尚未填 API 金鑰。請到「偏好設定 → AI / LLM」填寫（金鑰只存本機設定檔）。".into());
        }
    } else if cfg.engine == "llama" {
        if cfg.llama_model.is_empty() {
            return Some("尚未選擇 llama.cpp 模型。請在 AI 面板選內建 llama.cpp，下載 GGUF 模型後按「啟動」；還沒下載請先到模型管理下載。".into());
        }
        if !cfg.llama_url.starts_with("http://") && !cfg.llama_url.starts_with("https://") {
            return Some("llama.cpp 端點網址格式不對（預設 http://localhost:8080/v1）。請在 AI 面板重新啟動 llama-server。".into());
        }
    } else {
        if cfg.ollama_url.is_empty() {
            return Some("尚未填本機 Ollama 端點網址（預設 http://localhost:11434）。".into());
        }
        if !cfg.ollama_url.starts_with("http://") && !cfg.ollama_url.starts_with("https://") {
            return Some("Ollama 端點網址格式不對，需以 http:// 或 https:// 開頭。".into());
        }
        if cfg.ollama_model.is_empty() {
            return Some("尚未填 Ollama 模型名。請先在本機執行 ollama pull <模型名> 下載模型，再到「偏好設定 → AI / LLM」填模型名。".into());
        }
    }
    None
}

pub fn chat_endpoint(cfg: &LlmConfig) -> String {
    if cfg.engine == "api" {
        format!("{}/chat/completions", cfg.api_base_url)
    } else if cfg.engine == "llama" {
        format!("{}/chat/completions", cfg.llama_url)
    } else {
        format!("{}/api/chat", cfg.ollama_url)
    }
}

pub fn model_name(cfg: &LlmConfig) -> &str {
    if cfg.engine == "api" { &cfg.api_model } else if cfg.engine == "llama" { &cfg.llama_model } else { &cfg.ollama_model }
}

/// 金鑰保底遮罩：任何要顯示/記錄的字串先過這裡。
pub fn redact_key(text: &str, api_key: &str) -> String {
    let mut s = text.to_string();
    if api_key.len() >= 4 {
        s = s.replace(api_key, "***");
    }
    // Bearer <token> / sk-<token> 樣式一律遮罩
    for marker in ["Bearer ", "sk-"] {
        let mut out = String::new();
        let mut rest = s.as_str();
        while let Some(idx) = rest.find(marker) {
            out.push_str(&rest[..idx + marker.len()]);
            let after = &rest[idx + marker.len()..];
            let token_len = after
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
                .map(|c| c.len_utf8())
                .sum::<usize>();
            if token_len >= 8 {
                out.push_str("***");
                rest = &after[token_len..];
            } else {
                rest = after;
            }
        }
        out.push_str(rest);
        s = out;
    }
    s
}

/// 把傳輸層錯誤翻成清楚的中文說明（含 Ollama 安裝指引），與 JS 版同文案。
pub fn friendly_error(cfg: &LlmConfig, status: Option<u16>, raw: &str) -> String {
    let raw = redact_key(raw, &cfg.api_key);
    let lower = raw.to_lowercase();
    let conn_fail = lower.contains("connection refused")
        || lower.contains("failed to connect")
        || lower.contains("actively refused") || lower.contains("no connection could be made") || lower.contains("os error 10061") || lower.contains("dns")
        || lower.contains("timed out")
        || lower.contains("timeout");
    // #138 逾時明說，不誤報連不上（與 llm-core.js 同文案）
    if lower.contains("timed out") || lower.contains("timeout") {
        return format!(
            "模型逾時沒有回完（已等超過上限）。可能原因：模型還在載入、思考太久，或模型太大（顯存不足改走 CPU 會非常慢）。請縮小翻譯範圍、換小一點的模型，或確認模型狀態顯示就緒後再試。原始錯誤：{}",
            raw
        );
    }
    if cfg.engine == "ollama" {
        if conn_fail {
            return format!(
                "連不上本機 Ollama（{}）。請確認：1) 已安裝 Ollama（https://ollama.com 下載）；\
                 2) Ollama 正在執行（Windows 工作列圖示，或終端機執行 ollama serve）；\
                 3) 已下載模型（ollama pull {}）；4) 偏好設定裡的端點網址正確。原始錯誤：{}",
                cfg.ollama_url,
                if cfg.ollama_model.is_empty() { "<模型名>" } else { &cfg.ollama_model },
                raw
            );
        }
        if status == Some(404) {
            return format!(
                "Ollama 回應 404：模型「{}」可能尚未下載，請先執行 ollama pull {}，或確認模型名拼寫。原始訊息：{}",
                cfg.ollama_model, cfg.ollama_model, raw
            );
        }
    } else if cfg.engine == "llama" {
        if conn_fail {
            return format!(
                "連不上內建 llama.cpp（{}）。llama-server 可能還沒啟動或已停止：請在 AI 面板選好已下載模型後按「啟動 llama.cpp」，等狀態顯示就緒再試。若啟動失敗提示缺 DLL，請安裝 Microsoft VC++ 2015-2022 x64 Redistributable。原始錯誤：{}",
                cfg.llama_url, raw
            );
        }
        if status == Some(404) {
            return format!(
                "llama.cpp 回應 404：模型「{}」可能與目前啟動的模型不同，請在 AI 面板重新啟動該模型。原始訊息：{}",
                cfg.llama_model, raw
            );
        }
    } else {
        match status {
            Some(401) | Some(403) => {
                return format!(
                    "API 驗證失敗（HTTP {}）：請確認 API 金鑰正確、未過期，且該金鑰有使用模型「{}」的權限。原始訊息：{}",
                    status.unwrap(), cfg.api_model, raw
                );
            }
            Some(404) => {
                return format!(
                    "API 回應 404：請確認 base URL（{}）與模型名「{}」正確（base URL 通常以 /v1 結尾）。原始訊息：{}",
                    cfg.api_base_url, cfg.api_model, raw
                );
            }
            Some(429) => {
                return format!(
                    "API 回應 429（請求太頻繁或額度用完）：請稍後再試，或檢查服務商額度。原始訊息：{}",
                    raw
                );
            }
            _ => {}
        }
        if conn_fail {
            return format!(
                "連不上 API 服務（{}）：請確認網路連線與 base URL 正確。原始錯誤：{}",
                cfg.api_base_url, raw
            );
        }
    }
    match status {
        Some(s) => format!("LLM 服務回應錯誤（HTTP {}）：{}", s, raw),
        None if !raw.is_empty() => raw,
        None => "LLM 呼叫失敗（未知錯誤）。".into(),
    }
}

/// 非串流回應解析（與 llm-core.js parseChatResponse 同規格）。
pub fn parse_chat_response(engine: &str, json: &Value) -> String {
    if engine == "api" || engine == "llama" {
        if let Some(c) = json.get("choices").and_then(|v| v.get(0)) {
            if let Some(t) = c.pointer("/message/content").and_then(|v| v.as_str()) {
                return t.to_string();
            }
            if let Some(t) = c.get("text").and_then(|v| v.as_str()) {
                return t.to_string();
            }
        }
        return String::new();
    }
    if let Some(t) = json.pointer("/message/content").and_then(|v| v.as_str()) {
        return t.to_string();
    }
    if let Some(t) = json.get("response").and_then(|v| v.as_str()) {
        return t.to_string();
    }
    String::new()
}

/// 串流單行解析：api 為 SSE data: 行，ollama 為 NDJSON 行。回傳 delta 文字。
pub fn parse_stream_line(engine: &str, line: &str) -> Option<String> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    if engine == "api" || engine == "llama" {
        let data = line.strip_prefix("data:")?.trim();
        if data == "[DONE]" {
            return None;
        }
        let json: Value = serde_json::from_str(data).ok()?;
        let c = json.get("choices")?.get(0)?;
        if let Some(t) = c.pointer("/delta/content").and_then(|v| v.as_str()) {
            return Some(t.to_string());
        }
        if let Some(t) = c.pointer("/message/content").and_then(|v| v.as_str()) {
            return Some(t.to_string());
        }
        None
    } else {
        let json: Value = serde_json::from_str(line).ok()?;
        if let Some(t) = json.pointer("/message/content").and_then(|v| v.as_str()) {
            return Some(t.to_string());
        }
        if let Some(t) = json.get("response").and_then(|v| v.as_str()) {
            return Some(t.to_string());
        }
        None
    }
}

/// 請求 body（與 llm-core.js buildChatBody 同規格）。#138：max_tokens
/// 上限與 llama 思考強度只在呼叫端指定時送，一般對話不變。
pub fn build_chat_body(cfg: &LlmConfig, messages: &Value) -> Value {
    let mut body = json!({
        "model": model_name(cfg),
        "messages": messages,
        "stream": cfg.stream,
    });
    // #138 審查：max_tokens 只送內建 llama.cpp。雲端 API 規格不一
    // （部分新模型拒收 max_tokens、推理模型把思考算進上限而截斷），
    // 原本能用的雲端模型不能因本機防卡死參數被弄壞（與 llm-core.js 同規格）。
    if cfg.max_tokens > 0 && cfg.engine == "llama" {
        body["max_tokens"] = json!(cfg.max_tokens);
    }
    if cfg.engine == "llama" && !cfg.reasoning_effort.is_empty() {
        body["reasoning_effort"] = json!(cfg.reasoning_effort);
        let mut kwargs = json!({ "reasoning_effort": cfg.reasoning_effort });
        if cfg.reasoning_effort == "none" || cfg.reasoning_effort == "low" {
            kwargs["enable_thinking"] = json!(false);
        }
        body["chat_template_kwargs"] = kwargs;
    }
    body
}

fn agent(timeout: Duration) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout(timeout)
        .build()
}

/// 送出一次 chat 請求。on_delta 逐段收到串流文字（非串流時收到整段一次）。
/// 成功回完整文字；失敗回中文錯誤訊息（不含金鑰）。
pub fn chat(
    cfg: &LlmConfig,
    messages: &Value,
    timeout: Duration,
    on_delta: impl FnMut(&str),
) -> Result<String, String> {
    chat_inner(cfg, messages, timeout, on_delta, &AtomicBool::new(false))
}

/// #28/#138 可取消版：請求跑在 worker thread，本函式輪詢取消旗標。
/// 按取消立即回 CHAT_ABORTED（介面真停，不等模型吐出下一個
/// 位元組）；worker 在下一個檢查點丟棄 reader 關閉 HTTP 連線，
/// 後端收到斷線即停止生成，中止後不再回呼 on_delta。worker 最遲
/// 在整體逾時後結束，不會無限期殘留。送出前已取消則不發請求。
pub fn chat_cancellable(
    cfg: &LlmConfig,
    messages: &Value,
    timeout: Duration,
    on_delta: impl FnMut(&str) + Send + 'static,
    cancel: Arc<AtomicBool>,
) -> Result<String, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err(CHAT_ABORTED.to_string());
    }
    let cfg_owned = cfg.clone();
    let messages_owned = messages.clone();
    let cancel_worker = cancel.clone();
    let (tx, rx) = mpsc::channel::<Result<String, String>>();
    std::thread::spawn(move || {
        let mut on_delta = on_delta;
        let flag = cancel_worker.clone();
        let result = chat_inner(
            &cfg_owned,
            &messages_owned,
            timeout,
            move |delta| {
                if !flag.load(Ordering::SeqCst) {
                    on_delta(delta);
                }
            },
            &cancel_worker,
        );
        let _ = tx.send(result);
    });
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(CHAT_ABORTED.to_string());
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(result) => {
                if cancel.load(Ordering::SeqCst) {
                    return Err(CHAT_ABORTED.to_string());
                }
                return result;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err("LLM 工作執行失敗（worker 中斷）。".to_string());
            }
        }
    }
}

fn chat_inner(
    cfg: &LlmConfig,
    messages: &Value,
    timeout: Duration,
    mut on_delta: impl FnMut(&str),
    cancel: &AtomicBool,
) -> Result<String, String> {
    let cancelled = || cancel.load(Ordering::SeqCst);
    if cancelled() {
        return Err(CHAT_ABORTED.to_string());
    }
    if let Some(err) = validate_config(cfg) {
        return Err(err);
    }
    let url = chat_endpoint(cfg);
    let body = build_chat_body(cfg, messages);
    let mut req = agent(timeout)
        .post(&url)
        .set("Content-Type", "application/json");
    if cfg.engine == "api" && !cfg.api_key.is_empty() {
        req = req.set("Authorization", &format!("Bearer {}", cfg.api_key));
    }
    let resp = match req.send_string(&body.to_string()) {
        Ok(r) => {
            if cancelled() {
                // 丟棄 resp 即關閉連線，後端停止生成
                return Err(CHAT_ABORTED.to_string());
            }
            r
        }
        Err(ureq::Error::Status(status, r)) => {
            if cancelled() {
                return Err(CHAT_ABORTED.to_string());
            }
            let mut text = String::new();
            let _ = r.into_reader().take(8192).read_to_string(&mut text);
            let detail = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|j| {
                    j.pointer("/error/message")
                        .or_else(|| j.get("error"))
                        .or_else(|| j.get("message"))
                        .and_then(|v| v.as_str().map(|s| s.to_string()))
                })
                .unwrap_or_else(|| text.chars().take(500).collect());
            return Err(friendly_error(cfg, Some(status), &detail));
        }
        Err(ureq::Error::Transport(t)) => {
            if cancelled() {
                return Err(CHAT_ABORTED.to_string());
            }
            return Err(friendly_error(cfg, None, &t.to_string()));
        }
    };
    let content_type = resp.header("content-type").unwrap_or("").to_string();
    if cfg.stream && !content_type.contains("application/json") {
        let mut reader = BufReader::new(resp.into_reader());
        let mut full = String::new();
        loop {
            if cancelled() {
                // 丟棄 reader 關閉連線；已取消不再回呼 delta
                return Err(CHAT_ABORTED.to_string());
            }
            let mut line = String::new();
            let n = reader
                .read_line(&mut line)
                .map_err(|e| friendly_error(cfg, None, &e.to_string()))?;
            if n == 0 {
                break;
            }
            // 讀到一段後先檢查取消，再決定是否回呼，避免停止後還累積
            if cancelled() {
                return Err(CHAT_ABORTED.to_string());
            }
            if let Some(delta) = parse_stream_line(&cfg.engine, &line) {
                full.push_str(&delta);
                on_delta(&delta);
            }
        }
        if cancelled() {
            return Err(CHAT_ABORTED.to_string());
        }
        Ok(full)
    } else {
        // 非串流：分塊讀取並在每塊檢查取消，取消即丟棄 reader 關閉連線
        let mut reader = resp.into_reader();
        let mut bytes: Vec<u8> = Vec::new();
        let mut buf = [0u8; 8192];
        loop {
            if cancelled() {
                return Err(CHAT_ABORTED.to_string());
            }
            let n = reader
                .read(&mut buf)
                .map_err(|e| friendly_error(cfg, None, &e.to_string()))?;
            if n == 0 {
                break;
            }
            bytes.extend_from_slice(&buf[..n]);
        }
        if cancelled() {
            return Err(CHAT_ABORTED.to_string());
        }
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let json: Value = serde_json::from_str(&text).map_err(|_| {
            "LLM 服務回應格式無法解析（非 JSON），請確認 base URL / 端點指向相容的 chat 介面。"
                .to_string()
        })?;
        let out = parse_chat_response(&cfg.engine, &json);
        if !out.is_empty() {
            on_delta(&out);
        }
        Ok(out)
    }
}

/// 連線測試：送一句短訊息確認引擎/模型可用，回模型回覆（截斷）。
pub fn test_connection(cfg: &LlmConfig) -> Result<String, String> {
    let messages = json!([{ "role": "user", "content": "請只回覆兩個字：正常" }]);
    let reply = chat(cfg, &messages, Duration::from_secs(60), |_| {})?;
    Ok(reply.trim().chars().take(100).collect())
}

/// 通用 GET JSON（檢查更新用；只在使用者按下時由前端呼叫）。
pub fn http_get_json(url: &str) -> Result<Value, String> {
    let resp = agent(Duration::from_secs(15))
        .get(url)
        .call()
        .map_err(|e| format!("連線失敗：{}", e))?;
    let mut text = String::new();
    resp.into_reader()
        .read_to_string(&mut text)
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("回應不是 JSON：{}", e))
}

/// AI 上網搜尋（#63）：免金鑰 DuckDuckGo Lite 解析，
/// 或使用者自填搜尋 API（URL 含 {q}，JSON results/items/data）。
pub fn web_search(query: &str, api_url: &str, api_key: &str) -> Result<Value, String> {
    let q: String = query.trim().chars().take(300).collect();
    if q.is_empty() {
        return Err("搜尋關鍵字是空的".to_string());
    }
    let enc = percent_encode(&q);
    let strip_tags = |s: &str| -> String {
        let mut out = String::new();
        let mut in_tag = false;
        for c in s.chars() {
            match c {
                '<' => in_tag = true,
                '>' => in_tag = false,
                _ if !in_tag => out.push(c),
                _ => {}
            }
        }
        out.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
            .replace("&quot;", "\"").replace("&#x27;", "'").trim().to_string()
    };
    if !api_url.trim().is_empty() {
        let url = if api_url.contains("{q}") {
            api_url.replace("{q}", &enc)
        } else {
            format!("{}{}q={}", api_url, if api_url.contains('?') { "&" } else { "?" }, enc)
        };
        let mut req = agent(Duration::from_secs(15)).get(&url);
        if !api_key.trim().is_empty() {
            req = req.set("Authorization", &format!("Bearer {}", api_key.trim()));
        }
        let resp = req.call().map_err(|e| format!("搜尋 API 連線失敗：{}", e))?;
        let mut text = String::new();
        resp.into_reader().read_to_string(&mut text).map_err(|e| e.to_string())?;
        let json: Value = serde_json::from_str(&text)
            .map_err(|_| "搜尋 API 回應不是 JSON".to_string())?;
        let arr = json.get("results").or_else(|| json.get("items"))
            .or_else(|| json.get("data"))
            .or_else(|| json.pointer("/webPages/value"))
            .and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let results: Vec<Value> = arr.iter().take(6).filter_map(|r| {
            let url = r.get("url").or_else(|| r.get("link"))?.as_str()?;
            if !url.starts_with("http") { return None; }
            Some(json!({
                "title": r.get("title").or_else(|| r.get("name")).and_then(|v| v.as_str()).unwrap_or(""),
                "url": url,
                "snippet": r.get("snippet").or_else(|| r.get("description"))
                    .or_else(|| r.get("content")).and_then(|v| v.as_str()).unwrap_or("")
            }))
        }).collect();
        if results.is_empty() {
            return Err("搜尋 API 沒有回傳結果".to_string());
        }
        return Ok(json!({ "query": q, "source": "custom-api", "results": results }));
    }
    let url = format!("https://lite.duckduckgo.com/lite/?q={}", enc);
    let resp = agent(Duration::from_secs(15)).get(&url)
        .set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) PDF-Editor-TW")
        .call()
        .map_err(|e| format!("搜尋連線失敗（可能離線）：{}", e))?;
    let mut html = String::new();
    resp.into_reader().read_to_string(&mut html).map_err(|e| e.to_string())?;
    let mut snippets: Vec<String> = Vec::new();
    let mut rest = html.as_str();
    while let Some(i) = rest.find("result-snippet'>") {
        rest = &rest[i + 16..];
        if let Some(j) = rest.find("</td>") {
            snippets.push(strip_tags(&rest[..j]));
            rest = &rest[j..];
        } else { break; }
    }
    let mut results: Vec<Value> = Vec::new();
    let mut rest = html.as_str();
    while results.len() < 6 {
        let Some(i) = rest.find("result-link'") else { break };
        rest = &rest[i..];
        let Some(h) = rest.find("href=\"") else { break };
        rest = &rest[h + 6..];
        let Some(e) = rest.find('"') else { break };
        let mut link = strip_tags(&rest[..e]);
        rest = &rest[e..];
        if let Some(u) = link.find("uddg=") {
            let tail = &link[u + 5..];
            let end = tail.find('&').unwrap_or(tail.len());
            link = percent_decode(&tail[..end]);
        }
        let title = match (rest.find('>'), rest.find("</a>")) {
            (Some(a), Some(b)) if b > a => strip_tags(&rest[a + 1..b]),
            _ => String::new(),
        };
        if link.starts_with("http") {
            let idx = results.len();
            results.push(json!({ "title": title, "url": link,
                "snippet": snippets.get(idx).cloned().unwrap_or_default() }));
        }
    }
    if results.is_empty() {
        return Err("搜尋沒有結果（可能離線或服務暫時不可用）".to_string());
    }
    Ok(json!({ "query": q, "source": "duckduckgo-lite", "results": results }))
}

fn percent_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' =>
                out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::thread;

    /// 啟動一次性 mock HTTP server，回傳 base URL 與收到的請求（含標頭）。
    fn mock_server(response: &'static str) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 65536];
            let mut req = String::new();
            loop {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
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
            let _ = stream.write_all(response.as_bytes());
            req
        });
        (format!("http://127.0.0.1:{}", port), handle)
    }

    fn ollama_cfg(base: &str) -> LlmConfig {
        normalize_config(&json!({
            "llmEngine": "ollama", "llmOllamaUrl": base, "llmOllamaModel": "test-model"
        }))
    }
    fn api_cfg(base: &str) -> LlmConfig {
        normalize_config(&json!({
            "llmEngine": "api", "llmApiBaseUrl": base,
            "llmApiKey": "sk-testsecret123456", "llmApiModel": "test-model"
        }))
    }

    #[test]
    fn build_chat_body_reasoning_and_timeout() {
        // #138 llama 低思考強度 + max_tokens；未指定不送；逾時明說
        let cfg = normalize_config(&json!({
            "llmEngine": "llama", "llmLlamaModel": "Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf",
            "llmReasoningEffort": "low", "llmMaxTokens": 2048
        }));
        let body = build_chat_body(&cfg, &json!([{"role": "user", "content": "hi"}]));
        assert_eq!(body["reasoning_effort"], "low");
        assert_eq!(body["chat_template_kwargs"]["enable_thinking"], false);
        assert_eq!(body["max_tokens"], 2048);
        let plain = normalize_config(&json!({
            "llmEngine": "llama", "llmLlamaModel": "m", "llmReasoningEffort": "bogus"
        }));
        let body = build_chat_body(&plain, &json!([]));
        assert!(body.get("reasoning_effort").is_none());
        assert!(body.get("max_tokens").is_none());
        let msg = friendly_error(&cfg, None, "request timed out");
        assert!(msg.contains("模型逾時沒有回完"), "{}", msg);
        // #138 審查：雲端 API 不送 max_tokens/reasoning（原本能用的
        // 雲端模型不能被本機防卡死參數弄壞）
        let api = normalize_config(&json!({
            "llmEngine": "api", "llmApiModel": "m", "llmApiKey": "k",
            "llmReasoningEffort": "low", "llmMaxTokens": 100
        }));
        let body = build_chat_body(&api, &json!([]));
        assert!(body.get("max_tokens").is_none(), "{}", body);
        assert!(body.get("reasoning_effort").is_none(), "{}", body);
        assert!(body.get("chat_template_kwargs").is_none(), "{}", body);
    }

    #[test]
    fn ollama_stream_ndjson() {
        let body = "{\"message\":{\"role\":\"assistant\",\"content\":\"你好\"},\"done\":false}\n\
                    {\"message\":{\"role\":\"assistant\",\"content\":\"，世界\"},\"done\":true}\n";
        let resp = Box::leak(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            )
            .into_boxed_str(),
        );
        let (base, handle) = mock_server(resp);
        let cfg = ollama_cfg(&base);
        let mut deltas = Vec::new();
        let text = chat(
            &cfg,
            &json!([{ "role": "user", "content": "hi" }]),
            Duration::from_secs(10),
            |d| deltas.push(d.to_string()),
        )
        .unwrap();
        assert_eq!(text, "你好，世界");
        assert_eq!(deltas, vec!["你好", "，世界"]);
        let req = handle.join().unwrap();
        assert!(req.starts_with("POST /api/chat"), "{}", req);
        assert!(req.contains("\"model\":\"test-model\""), "{}", req);
    }

    #[test]
    fn api_stream_sse_and_auth_header() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"總\"}}]}\n\n\
                    data: {\"choices\":[{\"delta\":{\"content\":\"結\"}}]}\n\n\
                    data: [DONE]\n\n";
        let resp = Box::leak(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            )
            .into_boxed_str(),
        );
        let (base, handle) = mock_server(resp);
        let cfg = api_cfg(&format!("{}/v1", base));
        let text = chat(
            &cfg,
            &json!([{ "role": "user", "content": "hi" }]),
            Duration::from_secs(10),
            |_| {},
        )
        .unwrap();
        assert_eq!(text, "總結");
        let req = handle.join().unwrap();
        assert!(req.starts_with("POST /v1/chat/completions"), "{}", req);
        assert!(req.to_lowercase().contains("authorization: bearer sk-testsecret123456"), "請求未帶金鑰標頭");
    }

    #[test]
    fn api_401_error_redacts_key() {
        let body = "{\"error\":{\"message\":\"bad key sk-testsecret123456\"}}";
        let resp = Box::leak(
            format!(
                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            )
            .into_boxed_str(),
        );
        let (base, _handle) = mock_server(resp);
        let cfg = api_cfg(&base);
        let err = chat(
            &cfg,
            &json!([{ "role": "user", "content": "hi" }]),
            Duration::from_secs(10),
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("驗證失敗"), "{}", err);
        assert!(!err.contains("sk-testsecret123456"), "金鑰外洩: {}", err);
    }

    #[test]
    fn ollama_connection_refused_guide() {
        // 綁一個 port 後立刻釋放，確保連不上
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let cfg = ollama_cfg(&format!("http://127.0.0.1:{}", port));
        let err = chat(
            &cfg,
            &json!([{ "role": "user", "content": "hi" }]),
            Duration::from_secs(10),
            |_| {},
        )
        .unwrap_err();
        assert!(err.contains("連不上本機 Ollama"), "{}", err);
        assert!(err.contains("ollama pull"), "{}", err);
    }

    #[test]
    fn chat_cancelled_before_send_makes_no_request() {
        // #28：送出前已取消 -> 直接回 chat-aborted，完全不連線
        // （端點指向無人監聽的 port，若有發請求會是連不上錯誤而非中止）
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let cfg = ollama_cfg(&format!("http://127.0.0.1:{}", port));
        let cancel = Arc::new(AtomicBool::new(true));
        let err = chat_cancellable(
            &cfg,
            &json!([{ "role": "user", "content": "hi" }]),
            Duration::from_secs(10),
            |_| panic!("取消後不應回呼 delta"),
            cancel,
        )
        .unwrap_err();
        assert_eq!(err, CHAT_ABORTED);
    }

    #[test]
    fn chat_cancel_during_stream_closes_connection() {
        // #28：串流中取消 -> 下一段檢查即關閉連線、停止回呼 delta。
        // mock server 送第一段後等 client 斷線：讀到 EOF/錯誤即證明
        // 連線被關閉（後端據此停止生成），而非 client 默默丟棄 delta。
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 65536];
            let mut req = String::new();
            loop {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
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
            let head = "HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\n\
                        Transfer-Encoding: chunked\r\n\r\n";
            let _ = stream.write_all(head.as_bytes());
            let line1 = "{\"message\":{\"role\":\"assistant\",\"content\":\"第一段\"},\"done\":false}\n";
            let _ = stream.write_all(format!("{:x}\r\n{}\r\n", line1.len(), line1).as_bytes());
            let _ = stream.flush();
            // 等 client 取消並關閉連線；期間持續送段落，斷線後寫入/讀取失敗
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut closed = false;
            for _ in 0..50 {
                let line = "{\"message\":{\"role\":\"assistant\",\"content\":\"後續\"},\"done\":false}\n";
                if stream
                    .write_all(format!("{:x}\r\n{}\r\n", line.len(), line).as_bytes())
                    .is_err()
                {
                    closed = true;
                    break;
                }
                let _ = stream.flush();
                thread::sleep(Duration::from_millis(50));
                let mut b = [0u8; 1];
                match stream.read(&mut b) {
                    Ok(0) => {
                        closed = true;
                        break;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock
                        || e.kind() == std::io::ErrorKind::TimedOut => {}
                    Err(_) => {
                        closed = true;
                        break;
                    }
                    Ok(_) => {}
                }
            }
            closed
        });
        let cfg = ollama_cfg(&format!("http://127.0.0.1:{}", port));
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_in_delta = cancel.clone();
        let deltas = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let deltas_in_cb = deltas.clone();
        let err = chat_cancellable(
            &cfg,
            &json!([{ "role": "user", "content": "hi" }]),
            Duration::from_secs(10),
            move |d| {
                deltas_in_cb.lock().unwrap().push(d.to_string());
                // 收到第一段就模擬使用者按「停止生成」
                cancel_in_delta.store(true, Ordering::SeqCst);
            },
            cancel,
        )
        .unwrap_err();
        assert_eq!(err, CHAT_ABORTED);
        assert_eq!(*deltas.lock().unwrap(), vec!["第一段".to_string()],
            "停止後不再累積 delta");
        assert!(server.join().unwrap(), "server 應看到連線被關閉");
    }

    #[test]
    fn chat_cancel_with_no_output_returns_immediately() {
        // #138 審查：模型無輸出（連回應標頭都不送）時按取消要真停，
        // 不能等整體逾時。mock server 收完請求後沉默 10 秒。
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 65536];
            let mut req = String::new();
            loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    break;
                }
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
            thread::sleep(Duration::from_secs(10));
        });
        let cfg = ollama_cfg(&format!("http://127.0.0.1:{}", port));
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_later = cancel.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            cancel_later.store(true, Ordering::SeqCst);
        });
        let started = std::time::Instant::now();
        let err = chat_cancellable(
            &cfg,
            &json!([{ "role": "user", "content": "hi" }]),
            Duration::from_secs(30),
            |_| panic!("無輸出不應回呼 delta"),
            cancel,
        )
        .unwrap_err();
        assert_eq!(err, CHAT_ABORTED);
        assert!(started.elapsed() < Duration::from_secs(3),
            "取消應立即返回，實際 {:?}", started.elapsed());
        drop(server);
    }

    #[test]
    fn config_validation_and_redact() {
        let cfg = normalize_config(&json!({}));
        assert_eq!(cfg.engine, "ollama");
        assert_eq!(cfg.ollama_url, "http://localhost:11434");
        assert!(validate_config(&cfg).unwrap().contains("模型名"));
        let cfg2 = normalize_config(&json!({ "llmEngine": "api", "llmApiModel": "m" }));
        assert!(validate_config(&cfg2).unwrap().contains("金鑰"));
        assert_eq!(redact_key("Bearer abcdefgh1234", ""), "Bearer ***");
        assert_eq!(
            parse_chat_response("api", &json!({"choices":[{"message":{"content":"x"}}]})),
            "x"
        );
        assert_eq!(
            parse_chat_response("ollama", &json!({"message":{"content":"y"}})),
            "y"
        );
    }
}
