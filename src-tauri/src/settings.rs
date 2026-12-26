use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettings {
    pub notifier_enabled: bool,
    pub launch_on_startup: bool,
    pub poll_base_minutes: u32,
    pub poll_jitter_minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jwt_secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anilist_client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anilist_client_secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anilist_redirect_uri: Option<String>,
    #[serde(default)]
    pub lan_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lan_host: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub download_path: Option<String>,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            notifier_enabled: true,
            launch_on_startup: false,
            poll_base_minutes: 30,
            poll_jitter_minutes: 10,
            jwt_secret: Some(generate_secret_hex(32)),
            anilist_client_id: None,
            anilist_client_secret: None,
            anilist_redirect_uri: None,
            lan_enabled: false,
            lan_host: None,
            download_path: None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsPatch {
    pub notifier_enabled: Option<bool>,
    pub launch_on_startup: Option<bool>,
    pub poll_base_minutes: Option<u32>,
    pub poll_jitter_minutes: Option<u32>,
    pub jwt_secret: Option<String>,
    pub anilist_client_id: Option<String>,
    pub anilist_client_secret: Option<String>,
    pub anilist_redirect_uri: Option<String>,
    pub lan_enabled: Option<bool>,
    pub lan_host: Option<String>,
    #[serde(default)]
    pub download_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AppPaths {
    pub data_dir: PathBuf,
    pub config_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub log_dir: PathBuf,
    pub downloads_dir: PathBuf,
}

impl AppPaths {
    pub fn resolve() -> Self {
        let data_dir = resolve_env_path("MANVERSE_DATA_DIR").unwrap_or_else(|| {
            if cfg!(target_os = "windows") {
                dirs::config_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("ManVerse")
            } else if cfg!(target_os = "macos") {
                dirs::data_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("ManVerse")
            } else {
                dirs::data_local_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("manverse")
            }
        });

        let config_dir = resolve_env_path("MANVERSE_CONFIG_DIR").unwrap_or_else(|| {
            if cfg!(target_os = "windows") || cfg!(target_os = "macos") {
                data_dir.clone()
            } else {
                dirs::config_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("manverse")
            }
        });

        let cache_dir = resolve_env_path("MANVERSE_CACHE_DIR").unwrap_or_else(|| {
            if cfg!(target_os = "windows") {
                dirs::cache_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("ManVerse")
                    .join("cache")
            } else if cfg!(target_os = "macos") {
                dirs::cache_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("ManVerse")
            } else {
                dirs::cache_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("manverse")
            }
        });

        let log_dir = resolve_env_path("MANVERSE_LOG_DIR").unwrap_or_else(|| {
            if cfg!(target_os = "windows") {
                dirs::data_local_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("ManVerse")
                    .join("logs")
            } else if cfg!(target_os = "macos") {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("Library")
                    .join("Logs")
                    .join("ManVerse")
            } else {
                dirs::state_dir()
                    .or_else(dirs::data_local_dir)
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("manverse")
                    .join("logs")
            }
        });

        let downloads_dir = resolve_env_path("MANVERSE_DOWNLOAD_PATH").unwrap_or_else(|| {
            if cfg!(target_os = "windows") {
                dirs::data_local_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join("ManVerse")
                    .join("downloads")
            } else {
                data_dir.join("downloads")
            }
        });

        Self {
            data_dir,
            config_dir,
            cache_dir,
            log_dir,
            downloads_dir,
        }
    }

    pub fn settings_file(&self) -> PathBuf {
        self.config_dir.join("settings.json")
    }

    pub fn ensure_all(&self) -> std::io::Result<()> {
        for dir in [
            &self.data_dir,
            &self.config_dir,
            &self.cache_dir,
            &self.log_dir,
            &self.downloads_dir,
        ] {
            fs::create_dir_all(dir)?;
        }
        Ok(())
    }
}

fn resolve_env_path(key: &str) -> Option<PathBuf> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

pub fn generate_secret_hex(bytes_len: usize) -> String {
    let mut buf = vec![0u8; bytes_len];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

pub fn normalize_download_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub fn resolve_downloads_dir(paths: &AppPaths, settings: &DesktopSettings) -> PathBuf {
    settings
        .download_path
        .as_deref()
        .and_then(normalize_download_path)
        .map(PathBuf::from)
        .filter(|p| !p.is_file())
        .unwrap_or_else(|| paths.downloads_dir.clone())
}

pub fn apply_patch(current: &DesktopSettings, patch: DesktopSettingsPatch) -> DesktopSettings {
    let mut next = current.clone();
    if let Some(v) = patch.notifier_enabled {
        next.notifier_enabled = v;
    }
    if let Some(v) = patch.launch_on_startup {
        next.launch_on_startup = v;
    }
    if let Some(v) = patch.poll_base_minutes {
        next.poll_base_minutes = v.clamp(5, 24 * 60);
    }
    if let Some(v) = patch.poll_jitter_minutes {
        next.poll_jitter_minutes = v.min(120);
    }
    if let Some(v) = patch.jwt_secret {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            next.jwt_secret = Some(trimmed.to_string());
        }
    }
    if let Some(v) = patch.anilist_client_id {
        let trimmed = v.trim();
        next.anilist_client_id = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(v) = patch.anilist_client_secret {
        let trimmed = v.trim();
        next.anilist_client_secret = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(v) = patch.anilist_redirect_uri {
        let trimmed = v.trim();
        next.anilist_redirect_uri = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(v) = patch.lan_enabled {
        next.lan_enabled = v;
    }
    if let Some(v) = patch.lan_host {
        let trimmed = v.trim();
        next.lan_host = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(v) = patch.download_path {
        next.download_path = normalize_download_path(&v);
    }
    if next
        .jwt_secret
        .as_deref()
        .map(|s| s.trim().is_empty())
        .unwrap_or(true)
    {
        next.jwt_secret = Some(generate_secret_hex(32));
    }
    next
}

pub fn needs_sidecar_restart(old: &DesktopSettings, new: &DesktopSettings) -> bool {
    old.jwt_secret != new.jwt_secret
        || old.anilist_client_id != new.anilist_client_id
        || old.anilist_client_secret != new.anilist_client_secret
        || old.anilist_redirect_uri != new.anilist_redirect_uri
        || old.lan_enabled != new.lan_enabled
        || old.lan_host != new.lan_host
        || old.download_path != new.download_path
}

pub fn load_settings(path: &Path) -> DesktopSettings {
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(mut parsed) = serde_json::from_str::<DesktopSettings>(&raw) {
            parsed.download_path = parsed
                .download_path
                .as_deref()
                .and_then(normalize_download_path);
            if parsed
                .jwt_secret
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
            {
                parsed.jwt_secret = Some(generate_secret_hex(32));
                let _ = save_settings_atomic(path, &parsed);
            }
            return parsed;
        }
    }
    let defaults = DesktopSettings::default();
    let _ = save_settings_atomic(path, &defaults);
    defaults
}

pub fn save_settings_atomic(path: &Path, settings: &DesktopSettings) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let serialized = serde_json::to_vec_pretty(settings)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    let tmp_path = path.with_extension(format!("json.tmp.{}", std::process::id()));

    let mut file = fs::File::create(&tmp_path)?;
    file.write_all(&serialized)?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    drop(file);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }

    fs::rename(&tmp_path, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_preserves_unspecified_fields_and_detects_restart_need() {
        let base = DesktopSettings {
            jwt_secret: Some("secret-1".into()),
            ..DesktopSettings::default()
        };

        let ui_only = apply_patch(
            &base,
            DesktopSettingsPatch {
                notifier_enabled: Some(false),
                poll_base_minutes: Some(2), // clamped to 5
                ..Default::default()
            },
        );
        assert!(!ui_only.notifier_enabled);
        assert_eq!(ui_only.poll_base_minutes, 5);
        assert!(!needs_sidecar_restart(&base, &ui_only));

        let creds = apply_patch(
            &ui_only,
            DesktopSettingsPatch {
                anilist_client_id: Some("1234".into()),
                anilist_client_secret: Some("abcd".into()),
                anilist_redirect_uri: Some("http://127.0.0.1:3001/api/auth/anilist/callback".into()),
                ..Default::default()
            },
        );
        assert!(needs_sidecar_restart(&ui_only, &creds));
    }

    #[test]
    fn atomic_save_and_load_round_trip() {
        let dir = std::env::temp_dir().join(format!("manverse-settings-test-{}", std::process::id()));
        let file = dir.join("settings.json");
        let original = DesktopSettings {
            jwt_secret: Some("unit-test-secret".into()),
            anilist_client_id: Some("999".into()),
            ..DesktopSettings::default()
        };
        save_settings_atomic(&file, &original).expect("save succeeds");
        let loaded = load_settings(&file);
        assert_eq!(loaded.jwt_secret.as_deref(), Some("unit-test-secret"));
        assert_eq!(loaded.anilist_client_id.as_deref(), Some("999"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lan_fields_persist_and_legacy_json_defaults_cleanly() {
        let dir = std::env::temp_dir().join(format!("manverse-settings-lan-{}", std::process::id()));
        let file = dir.join("settings.json");

        let with_lan = apply_patch(
            &DesktopSettings {
                jwt_secret: Some("lan-secret".into()),
                ..DesktopSettings::default()
            },
            DesktopSettingsPatch {
                lan_enabled: Some(true),
                lan_host: Some("  https://manverse.example.com  ".into()),
                ..Default::default()
            },
        );
        assert!(with_lan.lan_enabled);
        assert_eq!(
            with_lan.lan_host.as_deref(),
            Some("https://manverse.example.com")
        );
        assert!(needs_sidecar_restart(&DesktopSettings::default(), &with_lan));

        let cleared_host = apply_patch(
            &with_lan,
            DesktopSettingsPatch {
                lan_host: Some("   ".into()),
                ..Default::default()
            },
        );
        assert_eq!(cleared_host.lan_host, None);
        assert!(needs_sidecar_restart(&with_lan, &cleared_host));

        save_settings_atomic(&file, &with_lan).expect("save lan settings succeeds");
        let loaded = load_settings(&file);
        assert!(loaded.lan_enabled);
        assert_eq!(
            loaded.lan_host.as_deref(),
            Some("https://manverse.example.com")
        );

        let legacy_json = r#"{
            "notifierEnabled": true,
            "launchOnStartup": false,
            "pollBaseMinutes": 30,
            "pollJitterMinutes": 10,
            "jwtSecret": "legacy-secret"
        }"#;
        fs::write(&file, legacy_json).expect("write legacy json");
        let legacy_loaded = load_settings(&file);
        assert!(!legacy_loaded.lan_enabled);
        assert_eq!(legacy_loaded.lan_host, None);
        assert_eq!(legacy_loaded.jwt_secret.as_deref(), Some("legacy-secret"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn download_path_persists_normalizes_and_triggers_restart() {
        let dir = std::env::temp_dir().join(format!(
            "manverse-settings-downloads-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");
        let file = dir.join("settings.json");
        let custom_dir = dir.join("library");
        let default_dir = dir.join("default-downloads");
        let paths = AppPaths {
            data_dir: dir.clone(),
            config_dir: dir.clone(),
            cache_dir: dir.join("cache"),
            log_dir: dir.join("logs"),
            downloads_dir: default_dir.clone(),
        };

        let base = DesktopSettings {
            jwt_secret: Some("dl-secret".into()),
            ..DesktopSettings::default()
        };
        assert_eq!(resolve_downloads_dir(&paths, &base), default_dir);

        let updated = apply_patch(
            &base,
            DesktopSettingsPatch {
                download_path: Some(format!("  {}  ", custom_dir.display())),
                ..Default::default()
            },
        );
        assert_eq!(
            updated.download_path.as_deref(),
            Some(custom_dir.to_string_lossy().as_ref())
        );
        assert!(needs_sidecar_restart(&base, &updated));
        assert_eq!(resolve_downloads_dir(&paths, &updated), custom_dir);

        save_settings_atomic(&file, &updated).expect("save download_path succeeds");
        let loaded = load_settings(&file);
        assert_eq!(loaded.download_path, updated.download_path);

        let cleared = apply_patch(
            &loaded,
            DesktopSettingsPatch {
                download_path: Some("   ".into()),
                ..Default::default()
            },
        );
        assert_eq!(cleared.download_path, None);
        assert!(needs_sidecar_restart(&loaded, &cleared));
        assert_eq!(resolve_downloads_dir(&paths, &cleared), default_dir);

        let regular_file = dir.join("not-a-directory.txt");
        fs::write(&regular_file, "oops").expect("write regular file");
        let file_configured = DesktopSettings {
            download_path: Some(regular_file.to_string_lossy().into_owned()),
            ..base
        };
        assert_eq!(resolve_downloads_dir(&paths, &file_configured), default_dir);

        let _ = fs::remove_dir_all(&dir);
    }
}
