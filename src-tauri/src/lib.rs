mod analyze;
mod devsync;
mod discord;
mod downloader;
mod extra;
mod importer;
mod iphone;
mod net;
mod share;
mod spotify;
mod storage;
mod tags;
mod tools;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(spotify::AuthState::default())
        .setup(|app| {
            // Set the window icon at runtime too, so dev builds show the current icon right away.
            use tauri::Manager;
            if let Some(w) = app.get_webview_window("main") {
                if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/128x128@2x.png")) {
                    let _ = w.set_icon(icon);
                }
            }
            if let Err(e) = devsync::init(app.handle()) {
                eprintln!("Device sync unavailable: {e}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            storage::app_paths,
            storage::load_json,
            storage::save_json,
            storage::delete_track_file,
            storage::files_exist,
            spotify::scrape_spotify_link,
            spotify::spotify_auth_start,
            spotify::spotify_auth_status,
            spotify::spotify_logout,
            spotify::spotify_api_get,
            downloader::search_matches,
            downloader::download_track,
            tags::write_tags,
            tags::write_bpm,
            importer::import_audio,
            net::http_get,
            net::cache_read,
            net::cache_write,
            net::cache_clear,
            net::cache_stats,
            net::cache_prune,
            storage::clear_data_file,
            storage::data_file_sizes,
            net::write_sidecar,
            tools::tools_status,
            tools::install_ytdlp,
            tools::update_ytdlp,
            tools::install_tool,
            discord::discord_presence,
            discord::discord_disconnect,
            tools::auto_update_ytdlp,
            extra::image_color,
            extra::read_audio_bytes,
            extra::save_cover,
            extra::list_images,
            extra::stream_url,
            extra::stream_fetch,
            extra::yt_list,
            share::audio_bitrates,
            share::export_playlist_zip,
            share::import_playlist_zip,
            extra::save_image_as,
            devsync::devsync_status,
            devsync::devsync_set_config,
            devsync::devsync_projection,
            devsync::devsync_library,
            devsync::devsync_record_play,
            devsync::devsync_set_baseline,
            devsync::devsync_remote_stats,
            devsync::devsync_open_pairing,
            devsync::devsync_close_pairing,
            devsync::devsync_scanning,
            devsync::devsync_nearby,
            devsync::devsync_request_pair,
            devsync::devsync_answer_pair,
            devsync::devsync_remove_device,
            devsync::devsync_leave,
            devsync::devsync_sync_now,
            devsync::devsync_send_songs,
            devsync::devsync_cancel_transfer,
            devsync::devsync_answer_offer,
            devsync::devsync_nearby_members,
            devsync::devsync_prune_pictures,
            analyze::analyze_audio,
            iphone::iphone_test,
            iphone::iphone_sync,
            iphone::iphone_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Offbeat")
        .run(|app, event| {
            // Save sync data (and the last bit of listening) when the app quits.
            if let tauri::RunEvent::Exit = event {
                devsync::shutdown(app);
            }
        });
}
