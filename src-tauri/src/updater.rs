use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// One of: "idle" | "checking" | "available" | "downloaded" | "error" | "managed"
    pub state: String,
    pub version: Option<String>,
    pub message: Option<String>,
    pub checked_at: Option<String>,
}

impl Default for UpdateStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            version: None,
            message: None,
            checked_at: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone)]
pub struct UpdaterState {
    status: Arc<Mutex<UpdateStatus>>,
}

impl UpdaterState {
    pub fn new() -> Self {
        let initial = if is_self_updatable_runtime() {
            UpdateStatus::default()
        } else {
            UpdateStatus {
                state: "managed".to_string(),
                version: None,
                message: Some(
                    "Updates are managed by your system package manager (.deb/.rpm/AUR).".into(),
                ),
                checked_at: Some(Utc::now().to_rfc3339()),
            }
        };
        Self {
            status: Arc::new(Mutex::new(initial)),
        }
    }

    pub fn get(&self) -> UpdateStatus {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn set(&self, next: UpdateStatus) {
        *self.status.lock().unwrap_or_else(|e| e.into_inner()) = next;
    }
}

pub fn is_self_updatable_for(
    target_os: &str,
    appimage_env: Option<&str>,
    appimage_writable: bool,
) -> bool {
    match target_os {
        "windows" | "macos" => true,
        "linux" => matches!(appimage_env, Some(p) if !p.trim().is_empty()) && appimage_writable,
        _ => false,
    }
}

pub fn is_self_updatable_runtime() -> bool {
    if cfg!(target_os = "windows") || cfg!(target_os = "macos") {
        return true;
    }
    let appimage = std::env::var("APPIMAGE").ok();
    let writable = appimage
        .as_deref()
        .map(is_path_writable)
        .unwrap_or(false);
    is_self_updatable_for("linux", appimage.as_deref(), writable)
}

fn is_path_writable(path_str: &str) -> bool {
    let path = Path::new(path_str);
    if !path.exists() {
        return false;
    }
    std::fs::OpenOptions::new()
        .write(true)
        .append(true)
        .open(path)
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gates_updater_by_platform_and_appimage_writability() {
        assert!(is_self_updatable_for("windows", None, false));
        assert!(is_self_updatable_for("macos", None, false));
        assert!(!is_self_updatable_for("linux", None, false));
        assert!(!is_self_updatable_for("linux", Some("/opt/ManVerse.AppImage"), false));
        assert!(is_self_updatable_for("linux", Some("/home/u/ManVerse.AppImage"), true));
    }
}
