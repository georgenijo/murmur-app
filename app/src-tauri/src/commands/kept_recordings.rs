//! Settings commands for the opt-in private recording store.

use tauri::Manager;

use crate::kept_recordings::{self, KeptRecordingsSummary};

fn require_main_window(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("Kept recordings are only available from the main window.".to_string())
    }
}

async fn with_store<T: Send + 'static>(
    app: &tauri::AppHandle,
    action: impl FnOnce(&std::path::Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|_| "Murmur's data folder is unavailable.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || action(&kept_recordings::root(&data)))
        .await
        .map_err(|_| "Murmur could not access kept recordings.".to_string())?
}

#[tauri::command]
pub async fn get_kept_recordings_summary(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<KeptRecordingsSummary, String> {
    require_main_window(window.label())?;
    with_store(&app, |root| Ok(kept_recordings::summary(root))).await
}

#[tauri::command]
pub async fn delete_kept_recordings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    require_main_window(window.label())?;
    with_store(&app, kept_recordings::delete_all).await
}
