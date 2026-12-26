pub mod storage;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            storage::storage_list,
            storage::storage_get,
            storage::storage_put,
            storage::storage_delete,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 5-Moves-Ahead Tauri application");
}
