use crate::notifier::{check_chapters_once, show_notification, NotifierState};
use crate::sidecar::SidecarSupervisor;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

pub fn setup_tray(
    app: &AppHandle,
    sidecar: SidecarSupervisor,
    notifier: NotifierState,
) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open", "Open ManVerse", true, None::<&str>)?;
    let check_item = MenuItem::with_id(
        app,
        "check_chapters",
        "Check for New Chapters",
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &check_item, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("manverse-tray")
        .menu(&menu)
        .tooltip("ManVerse")
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| match event.id().as_ref() {
            "open" => {
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            "check_chapters" => {
                let handle = app_handle.clone();
                let sc = sidecar.clone();
                let ns = notifier.clone();
                // Menu events arrive on the main thread, outside any Tokio context.
                tauri::async_runtime::spawn(async move {
                    // Asked for by hand, so say something even when nothing is new.
                    match check_chapters_once(&handle, &sc, &ns).await {
                        Ok(0) => show_notification(&handle, "ManVerse", "No new chapters."),
                        Ok(_) => {}
                        Err(_) => show_notification(
                            &handle,
                            "ManVerse",
                            "Could not check for new chapters.",
                        ),
                    }
                });
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if let Some(window) = tray.app_handle().get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

/// Whether the desktop actually draws tray icons. Some Linux desktops have no tray at all.
pub fn tray_host_available() -> bool {
    tray_host_available_with_timeout(250)
}

#[cfg(target_os = "linux")]
pub fn tray_host_available_with_timeout(timeout_ms: i32) -> bool {
    use gio::glib::prelude::ToVariant;
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) else {
        return false;
    };
    bus.call_sync(
        Some("org.freedesktop.DBus"),
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "NameHasOwner",
        Some(&("org.kde.StatusNotifierWatcher",).to_variant()),
        None,
        gio::DBusCallFlags::NONE,
        timeout_ms,
        gio::Cancellable::NONE,
    )
    .ok()
    .and_then(|reply| reply.get::<(bool,)>())
    .is_some_and(|(owned,)| owned)
}

#[cfg(not(target_os = "linux"))]
pub fn tray_host_available_with_timeout(_timeout_ms: i32) -> bool {
    true
}
