pub mod p2p;
pub mod share;
pub mod storage;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(p2p::P2pManager::new())
        .invoke_handler(tauri::generate_handler![
            p2p::p2p_generate_room_credentials,
            p2p::p2p_start_session,
            p2p::p2p_stop_session,
            p2p::p2p_update_local_bundle,
            p2p::p2p_get_discovered_peers,
            p2p::p2p_poll_received_bundles,
            p2p::p2p_sync_with_peer,
            p2p::p2p_revoke_room,
            storage::storage_list,
            storage::storage_get,
            storage::storage_put,
            storage::storage_delete,
            share::save_cheat_sheet_pdf,
            share::share_cheat_sheet_pdf,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 5-Moves-Ahead Tauri application");
}
