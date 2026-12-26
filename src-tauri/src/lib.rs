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
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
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
    wait_for_parent_pid_arg();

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
                        let token = val.into_owned();
                        *token_slot.lock().unwrap_or_else(|e| e.into_inner()) =
                            Some(token.clone());
                        let _ = deep_handle.emit("manverse:auth-callback", token);
                        if let Some(window) = deep_handle.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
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

#[cfg_attr(not(windows), allow(dead_code))]
fn strip_verbatim_prefix_str(raw: &str) -> Option<PathBuf> {
    if raw
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(r"\\?\UNC\"))
    {
        return Some(PathBuf::from(format!(r"\\{}", &raw[8..])));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return Some(PathBuf::from(rest));
    }
    None
}

pub(crate) fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        strip_verbatim_prefix_str(&path.to_string_lossy()).unwrap_or_else(|| path.to_path_buf())
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

fn parse_wait_pid_from_args<I, S>(args: I) -> Option<u32>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        let s = arg.as_ref();
        if s == "--wait-pid" {
            if let Some(val) = iter.next() {
                if let Ok(pid) = val.as_ref().trim().parse::<u32>() {
                    if pid > 0 {
                        return Some(pid);
                    }
                }
            }
        } else if let Some(val) = s.strip_prefix("--wait-pid=") {
            if let Ok(pid) = val.trim().parse::<u32>() {
                if pid > 0 {
                    return Some(pid);
                }
            }
        }
    }
    None
}

fn filter_wait_pid_args<I>(args: I) -> Vec<OsString>
where
    I: IntoIterator<Item = OsString>,
{
    let mut out = Vec::new();
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        let s = arg.to_string_lossy();
        if s == "--wait-pid" {
            let _ = iter.next();
            continue;
        }
        if s.starts_with("--wait-pid=") {
            continue;
        }
        out.push(arg);
    }
    out
}

fn wait_for_parent_pid(pid: u32) {
    if pid == 0 || pid == std::process::id() {
        return;
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
        };
        unsafe {
            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
            if !handle.is_null() {
                let _ = WaitForSingleObject(handle, 10_000);
                CloseHandle(handle);
            }
        }
    }

    #[cfg(unix)]
    {
        let pid_t = pid as libc::pid_t;
        if pid_t <= 0 {
            return;
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while std::time::Instant::now() < deadline {
            let rc = unsafe { libc::kill(pid_t, 0) };
            if rc != 0 {
                let err = std::io::Error::last_os_error().raw_os_error();
                if err != Some(libc::EPERM) {
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
}

fn wait_for_parent_pid_arg() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if let Some(pid) = parse_wait_pid_from_args(args) {
        wait_for_parent_pid(pid);
    }
}

pub(crate) async fn restart_now(app: AppHandle, state: &AppState) -> Result<(), String> {
    state.sidecar.stop().await;

    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let release_app = app.clone();
    if app
        .run_on_main_thread(move || {
            tauri_plugin_single_instance::destroy(&release_app);
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = tokio::time::timeout(std::time::Duration::from_millis(500), rx).await;
    }

    let current_exe = std::env::current_exe()
        .map_err(|e| format!("Failed to resolve current executable: {e}"))?;
    let exe_path = strip_verbatim_prefix(&current_exe);
    let mut forwarded_args = filter_wait_pid_args(std::env::args_os().skip(1));
    forwarded_args.push(OsString::from("--wait-pid"));
    forwarded_args.push(OsString::from(std::process::id().to_string()));

    std::process::Command::new(&exe_path)
        .args(&forwarded_args)
        .spawn()
        .map_err(|e| {
            format!(
                "Failed to spawn restarted application {}: {e}",
                exe_path.display()
            )
        })?;

    app.exit(0);
    Ok(())
}

fn resolve_ui_dir(resource_dir: Option<PathBuf>) -> Option<PathBuf> {
    if let Ok(override_dir) = std::env::var("MANVERSE_UI_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.join("index.html").is_file() {
                return Some(strip_verbatim_prefix(&path));
            }
        }
    }

    if let Some(dir) = resource_dir.map(|d| d.join("ui")) {
        if dir.join("index.html").is_file() {
            return Some(strip_verbatim_prefix(&dir));
        }
    }

    let dev_dist = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("app")
        .join("dist");
    if dev_dist.join("index.html").is_file() {
        return Some(strip_verbatim_prefix(&dev_dist));
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_verbatim_prefix_handles_unc_and_drive_paths() {
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\UNC\server\share\ManVerse\ui"),
            Some(PathBuf::from(r"\\server\share\ManVerse\ui"))
        );
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\unc\server\share\file.pdf"),
            Some(PathBuf::from(r"\\server\share\file.pdf"))
        );
        assert_eq!(
            strip_verbatim_prefix_str(r"\\?\C:\Users\ahm4d\Downloads\ManVerse"),
            Some(PathBuf::from(r"C:\Users\ahm4d\Downloads\ManVerse"))
        );
        assert_eq!(strip_verbatim_prefix_str(r"C:\Users\ahm4d\Downloads"), None);
        assert_eq!(strip_verbatim_prefix_str("/home/user/downloads"), None);

        #[cfg(not(windows))]
        {
            let p = PathBuf::from("/tmp/manverse/ui");
            assert_eq!(strip_verbatim_prefix(&p), p);
        }
        #[cfg(windows)]
        {
            assert_eq!(
                strip_verbatim_prefix(Path::new(r"\\?\C:\ManVerse\ui")),
                PathBuf::from(r"C:\ManVerse\ui")
            );
            assert_eq!(
                strip_verbatim_prefix(Path::new(r"\\?\UNC\nas\manga\ch1.pdf")),
                PathBuf::from(r"\\nas\manga\ch1.pdf")
            );
        }
    }

    #[test]
    fn parses_and_filters_wait_pid_arguments() {
        assert_eq!(parse_wait_pid_from_args(["--foo", "--wait-pid", "4242"]), Some(4242));
        assert_eq!(parse_wait_pid_from_args(["--wait-pid=9876"]), Some(9876));
        assert_eq!(parse_wait_pid_from_args(["--wait-pid", "0"]), None);
        assert_eq!(parse_wait_pid_from_args(["--wait-pid", "abc"]), None);

        let filtered = filter_wait_pid_args(vec![
            OsString::from("--minimized"),
            OsString::from("--wait-pid"),
            OsString::from("1234"),
            OsString::from("--wait-pid=5678"),
            OsString::from("manverse://auth?code=abc"),
        ]);
        assert_eq!(
            filtered,
            vec![
                OsString::from("--minimized"),
                OsString::from("manverse://auth?code=abc"),
            ]
        );
    }
}
