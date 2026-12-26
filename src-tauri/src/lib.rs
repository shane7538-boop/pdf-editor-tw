//! 繁中 PDF 編輯器 v10 Tauri 後端：Rust commands + dialog/opener plugin。
//! 介面為既有 HTML/CSS/JS（src/renderer/，組裝到 dist-tauri/），
//! 前端 bridge.js 把 window.api 對映到 invoke，操作方式與 Electron 版相同。

mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::rust_engine,
            commands::llm_chat,
            commands::llm_chat_cancel,
            commands::llm_test,
            commands::read_file_base64,
            commands::write_file_base64,
            commands::save_overwrite,
            commands::store_get,
            commands::store_set,
            commands::app_version,
            commands::read_asset_base64,
            commands::http_get_json,
            commands::tsa_request,
            commands::office_to_pdf,
            commands::web_to_pdf,
            commands::ocr_status,
            commands::ocr_recognize_cli,
            commands::verify_signatures,
            commands::scanner_list,
            commands::scanner_scan,
            commands::list_dir,
            commands::pending_open,
            commands::print_pdf,
            commands::print_images,
            commands::list_printers,
            commands::web_search,
            commands::email_document,
            commands::open_app_folder,
            commands::open_folder,
            commands::hf_search,
            commands::hf_files,
            commands::model_download,
            commands::model_cancel,
            commands::model_list,
            commands::model_start,
            commands::model_stop,
            commands::model_delete,
            commands::model_status,
            commands::model_runtime_install,
            commands::clipboard_write_image_rgba,
        ])
        .build(tauri::generate_context!())
        .expect("Tauri 應用程式啟動失敗")
        .run(|_app, event| {
            // v12：結束時停止內建 llama-server 子程序，避免變孤兒
            if matches!(event, tauri::RunEvent::Exit) {
                pdf_editor_core_lib::models::stop_inference();
            }
        });
}
