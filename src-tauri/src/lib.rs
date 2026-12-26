pub mod commands;
pub mod lan;
pub mod logging;
pub mod notifier;
pub mod settings;
pub mod sidecar;
pub mod tray;
pub mod updater;

use crate::logging::DesktopLogger;
use crate::notifier::{spawn_notifier_loop, NotifierState};
use crate::settings::{load_settings, AppPaths, DesktopSettings};
use crate::sidecar::SidecarSupervisor;
use crate::tray::{setup_tray, tray_host_available};
use crate::updater::UpdaterState;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

pub struct AppState {
    pub paths: AppPaths,
    pub settings: Arc<Mutex<DesktopSettings>>,
    pub logger: DesktopLogger,
    pub sidecar: SidecarSupervisor,
    pub notifier: NotifierState,
    pub updater: UpdaterState,
    pub pending_auth_token: Arc<Mutex<Option<String>>>,
    pub ui_dir: Arc<Mutex<Option<PathBuf>>>,
    pub tray_ready: AtomicBool,
    pub last_maximized: AtomicBool,
    pub tray_host_ready: AtomicBool,
    pub exit_started: AtomicBool,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = AppPaths::resolve();
    let _ = paths.ensure_all();
    let logger = DesktopLogger::new(paths.log_dir.clone());
    let settings = load_settings(&paths.settings_file());
    let sidecar = SidecarSupervisor::new(paths.clone(), logger.clone());
    let notifier = NotifierState::with_file(paths.config_dir.join("notifications.json"));
    let updater = UpdaterState::new();
    let pending_auth_token: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

    let app_state = AppState {
        paths: paths.clone(),
        settings: Arc::new(Mutex::new(settings.clone())),
        logger: logger.clone(),
        sidecar: sidecar.clone(),
        notifier: notifier.clone(),
        updater,
        pending_auth_token: pending_auth_token.clone(),
        ui_dir: Arc::new(Mutex::new(None)),
        tray_ready: AtomicBool::new(false),
        last_maximized: AtomicBool::new(false),
        tray_host_ready: AtomicBool::new(false),
        exit_started: AtomicBool::new(false),
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        .manage(app_state)
        .setup(move |app| {
            let handle = app.handle().clone();
            #[cfg(unix)]
            quit_on_signal(handle.clone());
            match setup_tray(&handle, sidecar.clone(), notifier.clone()) {
                Ok(()) => handle
                    .state::<AppState>()
                    .tray_ready
                    .store(true, Ordering::SeqCst),
                Err(err) => logger.record("warn", format!("System tray unavailable: {err}"), None),
            }

            // Probe tray host availability off the main loop so CloseRequested never blocks.
            let tray_probe_handle = handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let available = tray_host_available();
                tray_probe_handle
                    .state::<AppState>()
                    .tray_host_ready
                    .store(available, Ordering::SeqCst);
            });

            // Platform-native window chrome polish.
            #[cfg(target_os = "macos")]
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.set_decorations(true);
                let _ = window.set_title_bar_style(tauri::TitleBarStyle::Overlay);
            }

            #[cfg(target_os = "windows")]
            if let Some(window) = handle.get_webview_window("main") {
                apply_windows_chrome(&window);
            }

            // Startup failsafe: reveal the window if the frontend fails to show it promptly.
            let failsafe_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                if let Some(window) = failsafe_handle.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                    }
                }
            });

            // Forward deep-link OAuth callbacks (manverse://auth?code=... or ?token=...).
            let token_slot = pending_auth_token.clone();
            let deep_handle = handle.clone();
            app.deep_link().on_open_url(move |event| {
                for url in event.urls() {
                    if let Some((_, val)) = url
                        .query_pairs()
                        .find(|(k, _)| k == "token" || k == "code")
                    {
                        *token_slot.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some(val.into_owned());
                        if let Some(window) = deep_handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                }
            });

            // Boot compiled sidecar asynchronously.
            let resolved_ui = resolve_ui_dir(app.path().resource_dir().ok());
            *handle
                .state::<AppState>()
                .ui_dir
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = resolved_ui.clone();
            sidecar.set_lan_config(settings.lan_enabled, settings.lan_host.clone());

            let boot_handle = handle.clone();
            let boot_sidecar = sidecar.clone();
            let boot_settings = settings.clone();
            let boot_logger = logger.clone();
            let boot_ui = resolved_ui;
            tauri::async_runtime::spawn(async move {
                if let Err(err) = boot_sidecar
                    .start_or_restart(&boot_handle, &boot_settings, boot_ui)
                    .await
                {
                    boot_logger.record("error", format!("Initial sidecar start failed: {err}"), None);
                }
            });

            spawn_notifier_loop(handle, sidecar.clone(), notifier.clone());

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let state = window.state::<AppState>();
                let notifier_enabled = state
                    .settings
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .notifier_enabled;
                let tray_ready = state.tray_ready.load(Ordering::SeqCst);
                let tray_host_ready = state.tray_host_ready.load(Ordering::SeqCst);
                // Never hide without a tray icon to come back from: close and quit instead.
                if notifier_enabled && tray_ready && tray_host_ready {
                    // Minimize to System Tray instead of quitting while notifier is active.
                    api.prevent_close();
                    let _ = window.hide();
                }
                if notifier_enabled && tray_ready {
                    // Refresh tray host availability off the UI thread for subsequent close requests.
                    let refresh_handle = window.app_handle().clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        let available = tray_host_available();
                        refresh_handle
                            .state::<AppState>()
                            .tray_host_ready
                            .store(available, Ordering::SeqCst);
                    });
                }
            }
            WindowEvent::Resized(_) => {
                if let Ok(maximized) = window.is_maximized() {
                    let state = window.state::<AppState>();
                    if state.last_maximized.swap(maximized, Ordering::SeqCst) != maximized {
                        let _ = window.emit(
                            "window-state",
                            serde_json::json!({ "isMaximized": maximized }),
                        );
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap_state,
            commands::get_api_url,
            commands::get_internal_token,
            commands::get_settings,
            commands::update_settings,
            commands::get_update_status,
            commands::check_for_updates,
            commands::install_update,
            commands::get_notifier_events,
            commands::mark_all_notifier_read,
            commands::consume_auth_token,
            commands::log_event,
            commands::get_log_status,
            commands::get_log_events,
            commands::set_log_enabled,
            commands::clear_log_buffer,
            commands::open_log_folder,
            commands::get_crash_status,
            commands::open_crash_folder,
            commands::export_support_bundle,
            commands::restart_app,
            commands::clear_anilist_session,
            commands::get_lan_info,
            commands::set_lan_access,
            commands::check_lan_health,
            commands::get_downloads_path,
            commands::open_downloads_folder,
            commands::reveal_download_file,
            commands::pick_downloads_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building ManVerse Tauri application");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit)
            && !app_handle
                .state::<AppState>()
                .exit_started
                .swap(true, Ordering::SeqCst)
        {
            if let Some(window) = app_handle.get_webview_window("main") {
                let _ = window.hide();
            }
            let sidecar = app_handle.state::<AppState>().sidecar.clone();
            tauri::async_runtime::block_on(async move {
                sidecar.stop().await;
            });
        }
    });
}

/// Turns Ctrl+C, `kill` and session logout into a normal quit, which stops the sidecar first.
#[cfg(unix)]
fn quit_on_signal(app: tauri::AppHandle) {
    use tokio::signal::unix::{signal, SignalKind};
    tauri::async_runtime::spawn(async move {
        let (Ok(mut interrupt), Ok(mut terminate), Ok(mut hangup)) = (
            signal(SignalKind::interrupt()),
            signal(SignalKind::terminate()),
            signal(SignalKind::hangup()),
        ) else {
            return;
        };
        let mut received = 0;
        loop {
            tokio::select! {
                _ = interrupt.recv() => {}
                _ = terminate.recv() => {}
                _ = hangup.recv() => {}
            }
            received += 1;
            if received > 1 {
                // Insisting means the clean path is stuck. The sidecar sees stdin close.
                std::process::exit(130);
            }
            app.exit(0);
        }
    });
}

#[cfg(target_os = "windows")]
fn apply_windows_chrome(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_ROUND: u32 = 2;

    if let Ok(hwnd) = window.hwnd() {
        let raw_hwnd = hwnd.0 as windows_sys::Win32::Foundation::HWND;
        let dark_mode: i32 = 1;
        let corner_pref: u32 = DWMWCP_ROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &dark_mode as *const _ as *const _,
                std::mem::size_of::<i32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                raw_hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner_pref as *const _ as *const _,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

fn resolve_ui_dir(resource_dir: Option<PathBuf>) -> Option<PathBuf> {
    if let Ok(override_dir) = std::env::var("MANVERSE_UI_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.join("index.html").is_file() {
                return Some(path);
            }
        }
    }

    if let Some(dir) = resource_dir.map(|d| d.join("ui")) {
        if dir.join("index.html").is_file() {
            return Some(dir);
        }
    }

    let dev_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("app")
        .join("dist");
    if dev_dist.join("index.html").is_file() {
        return Some(dev_dist);
    }

    None
}
