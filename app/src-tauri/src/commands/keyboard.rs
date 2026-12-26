use crate::{injector, keyboard, MutexExt};
use std::sync::Mutex;
use tauri::Emitter;

#[derive(Default)]
struct ListenerRegistration(Option<(String, String)>);

impl ListenerRegistration {
    fn sync(&mut self, hotkey: &str, mode: &str, active: bool) -> bool {
        if active
            && self
                .0
                .as_ref()
                .is_some_and(|(key, active_mode)| key == hotkey && active_mode == mode)
        {
            return false;
        }
        self.0 = Some((hotkey.into(), mode.into()));
        true
    }
}

static REGISTRATION: Mutex<ListenerRegistration> = Mutex::new(ListenerRegistration(None));

fn validate_dictation_key(hotkey: &str) -> Result<(), String> {
    if keyboard::is_dictation_key_id(hotkey) {
        Ok(())
    } else {
        Err("That key can't start dictation. Choose another in Settings.".to_string())
    }
}

#[tauri::command]
pub fn start_keyboard_listener(
    app_handle: tauri::AppHandle,
    window: tauri::WebviewWindow,
    hotkey: String,
    mode: String,
) -> Result<(), String> {
    if !crate::dictation_owner::controls_hotkeys(window.label()) {
        return Err("Another window owns dictation".to_string());
    }
    const VALID_MODES: &[&str] = &["double_tap", "hold_down", "both"];
    if !VALID_MODES.contains(&mode.as_str()) {
        tracing::error!(target: "keyboard", "Invalid keyboard listener mode: {}", mode);
        return Err(format!(
            "Invalid mode '{}'. Expected one of: {}",
            mode,
            VALID_MODES.join(", ")
        ));
    }
    validate_dictation_key(&hotkey)?;
    if !injector::is_accessibility_enabled() {
        return Err(
            "Accessibility permission is required. Please grant it in System Settings.".to_string(),
        );
    }
    let mut registration = REGISTRATION.lock_or_recover();
    if registration.sync(&hotkey, &mode, keyboard::dictation_listener_active()) {
        keyboard::start_listener(app_handle, &hotkey, &mode);
    } else {
        // Reattach after a webview remount without resetting an in-flight hold
        // or double-tap. This also retries a failed shared rdev thread.
        keyboard::ensure_listener_thread_spawned(app_handle);
    }
    tracing::info!(target: "keyboard", "Keyboard listener started: mode={}, key={}, accessibility={}", mode, hotkey, injector::is_accessibility_enabled());
    Ok(())
}

#[tauri::command]
pub fn stop_keyboard_listener(window: tauri::WebviewWindow) {
    if !crate::dictation_owner::controls_hotkeys(window.label()) {
        return;
    }
    let mut registration = REGISTRATION.lock_or_recover();
    registration.0 = None;
    keyboard::stop_listener();
    tracing::info!(target: "keyboard", "Keyboard listener stopped: accessibility={}", injector::is_accessibility_enabled());
}

#[tauri::command]
pub fn update_keyboard_key(app_handle: tauri::AppHandle, hotkey: String) -> Result<(), String> {
    validate_dictation_key(&hotkey)?;
    let mut registration = REGISTRATION.lock_or_recover();
    let should_stop = keyboard::set_target_key(&hotkey);
    if let Some((key, _)) = registration.0.as_mut() {
        *key = hotkey.clone();
    }
    if should_stop {
        crate::dictation_owner::signal(&app_handle, crate::dictation_owner::Signal::HoldStop);
        tracing::info!(target: "keyboard", "Keyboard key changed while held — emitted stop; updated to: {}", hotkey);
    } else {
        tracing::info!(target: "keyboard", "Keyboard key updated to: {}", hotkey);
    }
    Ok(())
}

/// Mirror the dictation microphone selection for Fn/Globe key-down capture,
/// which opens before the webview can pass it with the start request. The
/// confirmed start still sends its own selection; a mismatch discards the
/// key-down audio and starts cold. Never logged.
#[tauri::command]
pub fn set_fn_capture_input(
    device_name: Option<String>,
    smart_auto: Option<crate::microphone_auto::SmartAutoRequest>,
) -> Result<(), String> {
    let input = match (device_name, smart_auto) {
        (Some(_), Some(_)) => {
            return Err("Smart Auto cannot be combined with a fixed microphone.".to_string())
        }
        (Some(device), None)
            if device.is_empty() || device.len() > 4_096 || device.contains('\0') =>
        {
            return Err("Invalid microphone identifier.".to_string())
        }
        (device, None) => keyboard::CaptureInput::Device(device),
        (None, Some(request)) => keyboard::CaptureInput::SmartAuto(request),
    };
    keyboard::set_fn_capture_input(input);
    Ok(())
}

#[tauri::command]
pub fn set_keyboard_recording(recording: bool) {
    keyboard::set_recording_state(recording);
}

#[tauri::command]
pub fn set_app_disabled(app_handle: tauri::AppHandle, disabled: bool) -> Result<(), String> {
    if disabled {
        crate::smart_auto_probe::preempt();
        crate::audio_lifecycle::retire_standby();
    }
    keyboard::set_app_disabled(disabled);
    tracing::info!(target: "keyboard", "set_app_disabled: {}", disabled);
    sync_tray_disabled_item(disabled);
    crate::commands::tray::sync_tray_disabled_state(&app_handle, disabled);
    app_handle
        .emit("app-disabled-changed", disabled)
        .map_err(|e| e.to_string())
}

static DISABLED_MENU_ITEM: std::sync::OnceLock<tauri::menu::CheckMenuItem<tauri::Wry>> =
    std::sync::OnceLock::new();

/// Called once from setup so the tray's "Disable Murmur" check item can be
/// kept in sync regardless of which surface flipped the state.
pub(crate) fn register_tray_disabled_item(item: tauri::menu::CheckMenuItem<tauri::Wry>) {
    let _ = DISABLED_MENU_ITEM.set(item);
}

fn sync_tray_disabled_item(disabled: bool) {
    if let Some(check) = DISABLED_MENU_ITEM.get() {
        let _ = check.set_checked(disabled);
    }
}

#[tauri::command]
pub fn get_app_disabled() -> bool {
    keyboard::is_app_disabled()
}

#[tauri::command]
pub fn set_paste_last_shortcut(
    app_handle: tauri::AppHandle,
    shortcut: Option<String>,
) -> Result<(), String> {
    let Some(shortcut) = shortcut else {
        keyboard::stop_paste_last_listener();
        return Ok(());
    };

    paste_last_shortcut_error(&shortcut)?;
    if !injector::is_accessibility_enabled() {
        return Err(
            "Accessibility permission is required for the Paste Last shortcut.".to_string(),
        );
    }
    // `start_paste_last_listener` validates before mutating its active target,
    // so an unsupported id or registration failure preserves the old binding.
    keyboard::start_paste_last_listener(app_handle, &shortcut)
}

fn paste_last_shortcut_error(shortcut: &str) -> Result<(), String> {
    keyboard::paste_last_shortcut_refusal(shortcut).map_err(|reason| {
        match reason {
            "reserved" => {
                "That shortcut belongs to macOS or Murmur. Choose another Paste Last shortcut."
            }
            "needs_modifier" => "Include Command, Option or Control in the Paste Last shortcut.",
            _ => "Unsupported Paste Last shortcut. Choose one from Settings.",
        }
        .to_string()
    })
}

/// Record the next key pressed for Settings. `kind` is `"trigger"` (one key
/// that starts dictation) or `"shortcut"` (a Paste Last chord). The result
/// arrives as a `key-capture` event carrying the returned token.
#[tauri::command]
pub fn begin_key_capture(app_handle: tauri::AppHandle, kind: String) -> Result<u64, String> {
    if !injector::is_accessibility_enabled() {
        return Err("Accessibility permission is required to record a key.".to_string());
    }
    keyboard::begin_key_capture(app_handle, &kind)
}

/// Stop the capture `token` without a result. A stale token is a no-op.
#[tauri::command]
pub fn cancel_key_capture(token: u64) {
    keyboard::cancel_key_capture(token);
}

#[cfg(test)]
mod tests {
    #[test]
    fn frontend_registration_is_idempotent_and_restarts_after_stop_or_change() {
        let mut registration = super::ListenerRegistration::default();
        assert!(registration.sync("shift_l", "hold_down", true));
        assert!(!registration.sync("shift_l", "hold_down", true));
        assert!(
            registration.sync("shift_l", "hold_down", false),
            "a failed listener must re-arm on retry"
        );
        assert!(registration.sync("alt_l", "hold_down", true));
        assert!(registration.sync("alt_l", "both", true));
        registration.0 = None;
        assert!(registration.sync("alt_l", "both", true));
    }
    use super::validate_dictation_key;

    #[test]
    fn dictation_ipc_accepts_only_trigger_keys() {
        for key in [
            "shift_l", "shift_r", "alt_l", "ctrl_r", "cmd_r", "fn", "f1", "f10", "f20", "f21",
            "up", "code_115",
        ] {
            assert!(validate_dictation_key(key).is_ok(), "{key}");
        }
        for key in [
            "", "f0", "space", "a", "escape", "code_82", "code_179", "mouse_4",
        ] {
            assert!(validate_dictation_key(key).is_err(), "{key}");
        }
    }

    #[test]
    fn paste_last_ipc_explains_each_refusal() {
        use super::paste_last_shortcut_error;
        assert!(paste_last_shortcut_error("shift+cmd+v").is_ok());
        assert!(paste_last_shortcut_error("command_shift_v").is_ok());
        assert!(paste_last_shortcut_error("cmd+v")
            .unwrap_err()
            .contains("macOS or Murmur"));
        assert!(paste_last_shortcut_error("cmd+comma")
            .unwrap_err()
            .contains("macOS or Murmur"));
        assert!(paste_last_shortcut_error("shift+v")
            .unwrap_err()
            .contains("Command, Option or Control"));
        for id in ["shift_l", "command_shift_p", "", "cmd+shift+v"] {
            assert!(paste_last_shortcut_error(id)
                .unwrap_err()
                .starts_with("Unsupported Paste Last shortcut"));
        }
    }
}
