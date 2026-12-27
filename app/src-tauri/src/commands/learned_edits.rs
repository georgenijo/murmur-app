//! Main-window access to spellings learned from edits after a paste.

use tauri::Manager;

use crate::learned_edits::{self, Swap};

fn require_main_window(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("Learned spellings are only available from the main window.".to_string())
    }
}

/// Hand over the spellings that were corrected often enough, each one once.
#[tauri::command]
pub async fn take_learned_spellings(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<Vec<Swap>, String> {
    require_main_window(window.label())?;
    let data = app
        .path()
        .app_data_dir()
        .map_err(|_| "Murmur's data folder is unavailable.".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        learned_edits::take_ready(&learned_edits::path(&data))
    })
    .await
    .map_err(|_| "Murmur could not read learned spellings.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::require_main_window;

    #[test]
    fn learned_spellings_are_main_window_only() {
        assert!(require_main_window("main").is_ok());
        for label in ["overlay", "log-viewer", "dictation-preview"] {
            assert!(require_main_window(label).is_err());
        }
    }
}
