use crate::lan::{build_lan_info, check_health, normalize_lan_target, LanAccessInfo, LanHealth};
use crate::logging::{
    DesktopCrashStatus, DesktopLogEvent, DesktopLogStatus, SupportBundleResult,
};
use crate::notifier::NotifierEvent;
use crate::settings::{
    apply_patch, needs_sidecar_restart, resolve_downloads_dir, save_settings_atomic,
    DesktopSettings, DesktopSettingsPatch,
};
use crate::updater::{is_self_updatable_runtime, UpdateCheckResult, UpdateStatus};
use crate::AppState;
use chrono::Utc;
use serde::Serialize;
use serde_json::Value;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapState {
    pub api_url: String,
    pub internal_token: String,
    pub api_ready: bool,
    pub is_maximized: bool,
    pub auth_token: Option<String>,
    pub lan_enabled: bool,
}

fn take_pending_auth_token(state: &AppState) -> Option<String> {
    state
        .pending_auth_token
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

#[tauri::command]
pub fn get_bootstrap_state(app: AppHandle, state: State<'_, AppState>) -> BootstrapState {
    let is_maximized = app
        .get_webview_window("main")
        .and_then(|window| window.is_maximized().ok())
        .unwrap_or(false);
    let (lan_enabled, _, _, _) = state.sidecar.lan_state();
    BootstrapState {
        api_url: state.sidecar.api_url(),
        internal_token: state.sidecar.internal_token(),
        api_ready: state.sidecar.is_ready(),
        is_maximized,
        auth_token: take_pending_auth_token(&state),
        lan_enabled,
    }
}

#[tauri::command]
pub fn get_api_url(state: State<'_, AppState>) -> String {
    state.sidecar.api_url()
}

#[tauri::command]
pub fn get_internal_token(state: State<'_, AppState>) -> String {
    state.sidecar.internal_token()
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> DesktopSettings {
    state
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[tauri::command]
pub async fn update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: DesktopSettingsPatch,
) -> Result<DesktopSettings, String> {
    let (old_settings, new_settings) = {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        let old = guard.clone();
        let next = apply_patch(&old, patch);
        *guard = next.clone();
        (old, next)
    };

    let settings_file = state.paths.settings_file();
    let settings_to_save = new_settings.clone();
    tauri::async_runtime::spawn_blocking(move || {
        save_settings_atomic(&settings_file, &settings_to_save)
    })
    .await
    .map_err(|e| format!("Failed to persist settings: {e}"))?
    .map_err(|e| format!("Failed to persist settings: {e}"))?;
    state.notifier.settings_changed();

    // Only touch OS autostart entry when launch_on_startup actually changed.
    if old_settings.launch_on_startup != new_settings.launch_on_startup {
        let manager = app.autolaunch();
        let _ = if new_settings.launch_on_startup {
            manager.enable()
        } else {
            manager.disable()
        };
    }

    if needs_sidecar_restart(&old_settings, &new_settings) {
        if old_settings.lan_enabled != new_settings.lan_enabled
            || old_settings.lan_host != new_settings.lan_host
        {
            state
                .sidecar
                .set_lan_config(new_settings.lan_enabled, new_settings.lan_host.clone());
        }
        let ui_dir = state
            .ui_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        state
            .sidecar
            .start_or_restart(&app, &new_settings, ui_dir)
            .await?;
    }

    Ok(new_settings)
}

#[tauri::command]
pub fn get_update_status(state: State<'_, AppState>) -> UpdateStatus {
    state.updater.get()
}

#[tauri::command]
pub async fn check_for_updates(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UpdateCheckResult, String> {
    if !is_self_updatable_runtime() {
        return Ok(UpdateCheckResult {
            ok: false,
            reason: Some("managed_by_package_manager".into()),
        });
    }

    state.updater.set(UpdateStatus {
        state: "checking".into(),
        version: None,
        message: Some("Checking for updates...".into()),
        checked_at: Some(Utc::now().to_rfc3339()),
    });
    let _ = app.emit("update-status", state.updater.get());

    let updater = match app.updater() {
        Ok(u) => u,
        Err(err) => {
            state.updater.set(UpdateStatus {
                state: "error".into(),
                version: None,
                message: Some(err.to_string()),
                checked_at: Some(Utc::now().to_rfc3339()),
            });
            let _ = app.emit("update-status", state.updater.get());
            return Ok(UpdateCheckResult {
                ok: false,
                reason: Some(err.to_string()),
            });
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let status = UpdateStatus {
                state: "available".into(),
                version: Some(update.version.clone()),
                message: Some(format!("Version {} is available.", update.version)),
                checked_at: Some(Utc::now().to_rfc3339()),
            };
            state.updater.set(status.clone());
            let _ = app.emit("update-status", status);
            Ok(UpdateCheckResult {
                ok: true,
                reason: None,
            })
        }
        Ok(None) => {
            let status = UpdateStatus {
                state: "idle".into(),
                version: None,
                message: Some("You are up to date.".into()),
                checked_at: Some(Utc::now().to_rfc3339()),
            };
            state.updater.set(status.clone());
            let _ = app.emit("update-status", status);
            Ok(UpdateCheckResult {
                ok: true,
                reason: Some("up_to_date".into()),
            })
        }
        Err(err) => {
            let status = UpdateStatus {
                state: "error".into(),
                version: None,
                message: Some(err.to_string()),
                checked_at: Some(Utc::now().to_rfc3339()),
            };
            state.updater.set(status.clone());
            let _ = app.emit("update-status", status);
            Ok(UpdateCheckResult {
                ok: false,
                reason: Some(err.to_string()),
            })
        }
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if !is_self_updatable_runtime() {
        return Err("Updates are managed by your system package manager".into());
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Err("No update available".into());
    };
    state.updater.set(UpdateStatus {
        state: "downloaded".into(),
        version: Some(update.version.clone()),
        message: Some("Downloading and installing update...".into()),
        checked_at: Some(Utc::now().to_rfc3339()),
    });
    let _ = app.emit("update-status", state.updater.get());
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    crate::restart_now(app, &state).await
}

#[tauri::command]
pub fn get_notifier_events(state: State<'_, AppState>) -> Vec<NotifierEvent> {
    state.notifier.list()
}

#[tauri::command]
pub async fn mark_all_notifier_read(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<NotifierEvent>, String> {
    let notifier = state.notifier.clone();
    let events = tauri::async_runtime::spawn_blocking(move || notifier.mark_all_read())
        .await
        .map_err(|e| e.to_string())?;
    let _ = app.emit("notifier-events", events.clone());
    Ok(events)
}

#[tauri::command]
pub fn consume_auth_token(state: State<'_, AppState>) -> Option<String> {
    take_pending_auth_token(&state)
}

#[tauri::command]
pub fn log_event(state: State<'_, AppState>, message: String, data: Option<Value>) {
    state.logger.record("info", message, data);
}

#[tauri::command]
pub async fn get_log_status(state: State<'_, AppState>) -> Result<DesktopLogStatus, String> {
    let logger = state.logger.clone();
    tauri::async_runtime::spawn_blocking(move || logger.status())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_log_events(state: State<'_, AppState>, limit: Option<usize>) -> Vec<DesktopLogEvent> {
    state.logger.events(limit.unwrap_or(50))
}

#[tauri::command]
pub fn set_log_enabled(state: State<'_, AppState>, enabled: bool) -> DesktopLogStatus {
    state.logger.set_enabled(enabled)
}

#[tauri::command]
pub fn clear_log_buffer(state: State<'_, AppState>) {
    state.logger.clear();
}

#[tauri::command]
pub async fn open_log_folder(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.logger.log_dir().to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || {
        app.opener()
            .open_path(dir, None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_crash_status(state: State<'_, AppState>) -> Result<DesktopCrashStatus, String> {
    let logger = state.logger.clone();
    tauri::async_runtime::spawn_blocking(move || logger.crash_status())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_crash_folder(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.logger.crash_dir();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = std::fs::create_dir_all(&dir);
        let opener_dir = crate::strip_verbatim_prefix(&dir);
        app.opener()
            .open_path(opener_dir.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_support_bundle(
    state: State<'_, AppState>,
    renderer_bundle: Value,
) -> Result<SupportBundleResult, String> {
    let logger = state.logger.clone();
    tauri::async_runtime::spawn_blocking(move || logger.export_support_bundle(renderer_bundle))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restart_app(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    crate::restart_now(app, &state).await
}

#[tauri::command]
pub fn clear_anilist_session(state: State<'_, AppState>) {
    *state
        .pending_auth_token
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
}

fn ui_dir_available(dir: &Option<PathBuf>) -> bool {
    dir.as_ref()
        .is_some_and(|p| p.join("index.html").is_file())
}

#[tauri::command]
pub async fn get_lan_info(state: State<'_, AppState>) -> Result<LanAccessInfo, String> {
    let (enabled, host, port, running) = state.sidecar.lan_state();
    let ui_available = {
        let guard = state.ui_dir.lock().unwrap_or_else(|e| e.into_inner());
        ui_dir_available(&guard)
    };
    tauri::async_runtime::spawn_blocking(move || {
        build_lan_info(enabled, host, port, running, ui_available)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_lan_access(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
    host: Option<String>,
) -> Result<LanAccessInfo, String> {
    let normalized_host = match host {
        Some(raw) => normalize_lan_target(&raw)?,
        None => None,
    };

    let settings = {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        guard.lan_enabled = enabled;
        guard.lan_host = normalized_host.clone();
        guard.clone()
    };

    let settings_file = state.paths.settings_file();
    let settings_to_save = settings.clone();
    tauri::async_runtime::spawn_blocking(move || {
        save_settings_atomic(&settings_file, &settings_to_save)
    })
    .await
    .map_err(|e| format!("Failed to persist settings: {e}"))?
    .map_err(|e| format!("Failed to persist settings: {e}"))?;

    let ui_dir = state
        .ui_dir
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let ui_available = ui_dir_available(&ui_dir);

    state.sidecar.set_lan_config(enabled, normalized_host);
    state
        .sidecar
        .start_or_restart(&app, &settings, ui_dir)
        .await?;
    let (lan_enabled, lan_host, port, running) = state.sidecar.lan_state();
    Ok(build_lan_info(
        lan_enabled,
        lan_host,
        port,
        running,
        ui_available,
    ))
}

#[tauri::command]
pub async fn check_lan_health(
    state: State<'_, AppState>,
    host: Option<String>,
) -> Result<LanHealth, String> {
    let port = state.sidecar.port();
    let target_host = host
        .filter(|h| !h.trim().is_empty())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    Ok(check_health(&target_host, port).await)
}

pub fn resolve_downloads_root(state: &AppState) -> PathBuf {
    let settings = state.settings.lock().unwrap_or_else(|e| e.into_inner());
    resolve_downloads_dir(&state.paths, &settings)
}

pub fn resolve_safe_download_file(
    downloads_root: &Path,
    relative_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = relative_path.trim();
    if trimmed.is_empty() {
        return Err("Relative path cannot be empty".to_string());
    }
    if trimmed.contains('\0') {
        return Err("Relative path contains invalid NUL byte".to_string());
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err("Path must be relative to the downloads folder".to_string());
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err("Path cannot contain a drive prefix".to_string());
    }

    let mut clean_rel = PathBuf::new();
    for segment in trimmed.split(['/', '\\']) {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return Err("Path cannot escape the downloads folder".to_string());
        }
        clean_rel.push(segment);
    }
    if clean_rel.as_os_str().is_empty() {
        return Err("Relative path cannot be empty".to_string());
    }

    for component in Path::new(trimmed).components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir => {
                return Err("Path cannot escape the downloads folder".to_string());
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("Path must be relative to the downloads folder".to_string());
            }
        }
    }

    let candidate = downloads_root.join(&clean_rel);
    if downloads_root.exists() {
        let canonical_root = std::fs::canonicalize(downloads_root)
            .map_err(|e| format!("Failed to resolve downloads folder: {e}"))?;
        if candidate.exists() || std::fs::symlink_metadata(&candidate).is_ok() {
            let canonical_target = std::fs::canonicalize(&candidate)
                .map_err(|e| format!("Failed to resolve download file: {e}"))?;
            if !canonical_target.starts_with(&canonical_root) {
                return Err("Resolved path escapes the downloads folder".to_string());
            }
            return Ok(canonical_target);
        }

        let mut ancestor = candidate.parent();
        while let Some(dir) = ancestor {
            if dir.exists() {
                let canonical_dir = std::fs::canonicalize(dir)
                    .map_err(|e| format!("Failed to resolve download directory: {e}"))?;
                if !canonical_dir.starts_with(&canonical_root) {
                    return Err("Resolved path escapes the downloads folder".to_string());
                }
                break;
            }
            ancestor = dir.parent();
        }
    }

    Ok(candidate)
}

#[tauri::command]
pub fn get_downloads_path(state: State<'_, AppState>) -> String {
    resolve_downloads_root(&state)
        .to_string_lossy()
        .into_owned()
}

#[tauri::command]
pub async fn open_downloads_folder(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let dir = resolve_downloads_root(&state);
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create downloads folder: {e}"))?;
        let opener_dir = crate::strip_verbatim_prefix(&dir);
        app.opener()
            .open_path(opener_dir.to_string_lossy().into_owned(), None::<&str>)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn reveal_download_file(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<(), String> {
    let downloads_root = resolve_downloads_root(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let target = resolve_safe_download_file(&downloads_root, &relative_path)?;
        if !target.exists() {
            return Err(format!("Download file not found: {}", target.display()));
        }
        let opener_target = crate::strip_verbatim_prefix(&target);
        app.opener()
            .reveal_item_in_dir(&opener_target)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pick_downloads_folder(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let pick_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        pick_app.dialog().file().blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("Failed to open folder picker: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };

    let selected_path = file_path
        .into_path()
        .map_err(|e| format!("Selected folder is not a local filesystem path: {e}"))?;
    let selected_str = selected_path.to_string_lossy().trim().to_string();
    if selected_str.is_empty() {
        return Ok(None);
    }

    let (old_settings, new_settings) = {
        let mut guard = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        let old = guard.clone();
        let next = apply_patch(
            &old,
            DesktopSettingsPatch {
                download_path: Some(selected_str),
                ..Default::default()
            },
        );
        *guard = next.clone();
        (old, next)
    };

    let settings_file = state.paths.settings_file();
    let settings_to_save = new_settings.clone();
    tauri::async_runtime::spawn_blocking(move || {
        save_settings_atomic(&settings_file, &settings_to_save)
    })
    .await
    .map_err(|e| format!("Failed to persist settings: {e}"))?
    .map_err(|e| format!("Failed to persist settings: {e}"))?;

    if needs_sidecar_restart(&old_settings, &new_settings) {
        let ui_dir = state
            .ui_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        state
            .sidecar
            .start_or_restart(&app, &new_settings, ui_dir)
            .await?;
    }

    Ok(new_settings.download_path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logging::DesktopLogger;
    use crate::notifier::NotifierState;
    use crate::settings::AppPaths;
    use crate::sidecar::SidecarSupervisor;
    use crate::updater::UpdaterState;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};

    fn make_test_state(dir: &Path, download_path: Option<String>) -> AppState {
        let paths = AppPaths {
            data_dir: dir.to_path_buf(),
            config_dir: dir.to_path_buf(),
            cache_dir: dir.join("cache"),
            log_dir: dir.join("logs"),
            downloads_dir: dir.join("default-downloads"),
        };
        let logger = DesktopLogger::new(paths.log_dir.clone());
        let sidecar = SidecarSupervisor::new(paths.clone(), logger.clone());
        let settings = DesktopSettings {
            download_path,
            ..DesktopSettings::default()
        };
        AppState {
            paths: paths.clone(),
            settings: Arc::new(Mutex::new(settings)),
            logger,
            sidecar,
            notifier: NotifierState::with_file(paths.config_dir.join("notifications.json")),
            updater: UpdaterState::new(),
            pending_auth_token: Arc::new(Mutex::new(None)),
            ui_dir: Arc::new(Mutex::new(None)),
            tray_ready: AtomicBool::new(false),
            last_maximized: AtomicBool::new(false),
            tray_host_ready: AtomicBool::new(false),
            exit_started: AtomicBool::new(false),
        }
    }

    #[test]
    fn resolve_downloads_root_prefers_non_empty_configured_path() {
        let dir = std::env::temp_dir().join(format!("manverse-cmd-root-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");

        let default_state = make_test_state(&dir, None);
        assert_eq!(
            resolve_downloads_root(&default_state),
            dir.join("default-downloads")
        );

        let blank_state = make_test_state(&dir, Some("   ".into()));
        assert_eq!(
            resolve_downloads_root(&blank_state),
            dir.join("default-downloads")
        );

        let custom_dir = dir.join("custom-library");
        let custom_state = make_test_state(&dir, Some(format!(" {} ", custom_dir.display())));
        assert_eq!(resolve_downloads_root(&custom_state), custom_dir);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_safe_download_file_allows_relative_and_rejects_traversal() {
        let dir = std::env::temp_dir().join(format!("manverse-cmd-safe-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let root = dir.join("downloads");
        let manga_dir = root.join("Solo Leveling");
        std::fs::create_dir_all(&manga_dir).expect("create manga dir");
        let chapter_file = manga_dir.join("Chapter 01.pdf");
        std::fs::write(&chapter_file, b"%PDF-1.4").expect("write chapter file");

        let resolved =
            resolve_safe_download_file(&root, "Solo Leveling/Chapter 01.pdf").expect("valid path");
        assert_eq!(
            resolved,
            std::fs::canonicalize(&chapter_file).expect("canonical chapter file")
        );

        let future_path =
            resolve_safe_download_file(&root, "./Solo Leveling/Chapter 02.pdf").expect("valid non-existent path");
        assert_eq!(future_path, root.join("Solo Leveling").join("Chapter 02.pdf"));

        for bad in [
            "",
            "   ",
            ".",
            "/etc/passwd",
            "\\Windows\\System32\\drivers\\etc\\hosts",
            "C:\\Users\\test\\file.pdf",
            "D:file.pdf",
            "../secret.txt",
            "Solo Leveling/../../etc/passwd",
            "Solo Leveling\\..\\..\\etc\\passwd",
            "bad\0name.pdf",
        ] {
            assert!(
                resolve_safe_download_file(&root, bad).is_err(),
                "expected rejection for path: {bad:?}"
            );
        }

        #[cfg(unix)]
        {
            let outside_dir = dir.join("outside");
            std::fs::create_dir_all(&outside_dir).expect("create outside dir");
            let outside_file = outside_dir.join("secret.txt");
            std::fs::write(&outside_file, b"secret").expect("write outside file");
            let link_path = root.join("escape-link");
            std::os::unix::fs::symlink(&outside_dir, &link_path).expect("create symlink");

            assert!(
                resolve_safe_download_file(&root, "escape-link/secret.txt").is_err(),
                "expected symlink escape to be rejected"
            );
            assert!(
                resolve_safe_download_file(&root, "escape-link/missing.txt").is_err(),
                "expected symlink ancestor escape to be rejected"
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }
}
