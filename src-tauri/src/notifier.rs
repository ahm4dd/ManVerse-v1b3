use crate::sidecar::SidecarSupervisor;
use crate::AppState;
use chrono::Utc;
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex as AsyncMutex, Notify};
use tauri_plugin_notification::NotificationExt;

const MAX_NOTIFIER_EVENTS: usize = 50;
/// Soon after launch, so a short session still learns about new chapters.
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(60);
/// Longer than the API's own limit for one check.
const CHECK_TIMEOUT: Duration = Duration::from_secs(150);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifierEvent {
    pub id: String,
    #[serde(rename = "type")]
    pub event_type: String,
    pub title: String,
    pub message: String,
    pub time: String,
    pub timestamp: i64,
    pub read: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_manga_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChapterReleaseUpdate {
    provider: Option<String>,
    provider_manga_id: Option<i64>,
    series_title: Option<String>,
    chapter_number: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ApiEnvelope<T> {
    success: bool,
    data: Option<T>,
}

#[derive(Clone)]
pub struct NotifierState {
    events: Arc<Mutex<VecDeque<NotifierEvent>>>,
    file: Option<PathBuf>,
    http_client: reqwest::Client,
    /// Keeps a manual check and the timer from announcing the same chapters twice.
    checking: Arc<AsyncMutex<()>>,
    settings_changed: Arc<Notify>,
}

impl NotifierState {
    pub fn new() -> Self {
        let http_client = reqwest::Client::builder()
            .no_proxy()
            .timeout(CHECK_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            events: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_NOTIFIER_EVENTS))),
            file: None,
            http_client,
            checking: Arc::new(AsyncMutex::new(())),
            settings_changed: Arc::new(Notify::new()),
        }
    }

    /// Keeps the event list across restarts.
    pub fn with_file(file: PathBuf) -> Self {
        let saved: VecDeque<NotifierEvent> = std::fs::read(&file)
            .ok()
            .and_then(|raw| serde_json::from_slice(&raw).ok())
            .unwrap_or_default();
        let state = Self {
            file: Some(file),
            ..Self::new()
        };
        state
            .events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .extend(saved.into_iter().take(MAX_NOTIFIER_EVENTS));
        state
    }

    /// Wakes the timer so new notifier settings apply at once.
    pub fn settings_changed(&self) {
        self.settings_changed.notify_one();
    }

    pub fn list(&self) -> Vec<NotifierEvent> {
        self.events
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    pub fn mark_all_read(&self) -> Vec<NotifierEvent> {
        let mut guard = self.events.lock().unwrap_or_else(|e| e.into_inner());
        for ev in guard.iter_mut() {
            ev.read = true;
        }
        self.save(&guard);
        guard.iter().cloned().collect()
    }

    pub fn push(&self, event: NotifierEvent) {
        let mut guard = self.events.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() >= MAX_NOTIFIER_EVENTS {
            guard.pop_back();
        }
        guard.push_front(event);
        self.save(&guard);
    }

    fn save(&self, events: &VecDeque<NotifierEvent>) {
        let Some(file) = &self.file else { return };
        let Ok(raw) = serde_json::to_vec(events) else { return };
        let tmp = file.with_extension("json.tmp");
        // Best effort: a lost write only loses notification history, never library data.
        if std::fs::write(&tmp, raw).is_ok() {
            let _ = std::fs::rename(&tmp, file);
        }
    }
}

impl Default for NotifierState {
    fn default() -> Self {
        Self::new()
    }
}

/// Asks the API for new chapters and announces them. Returns how many there were.
pub async fn check_chapters_once(
    app: &AppHandle,
    sidecar: &SidecarSupervisor,
    state: &NotifierState,
) -> Result<usize, String> {
    let _checking = state.checking.lock().await;
    let url = format!("{}/api/notifications/chapters", sidecar.api_url());

    let envelope = state
        .http_client
        .get(&url)
        .header("X-ManVerse-Token", sidecar.internal_token())
        .send()
        .await
        .map_err(|e| format!("Chapter check request failed: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Chapter check was refused: {e}"))?
        .json::<ApiEnvelope<Vec<ChapterReleaseUpdate>>>()
        .await
        .map_err(|e| format!("Chapter check returned an unreadable reply: {e}"))?;

    if !envelope.success {
        return Err("Chapter check failed".to_string());
    }

    let updates = envelope.data.unwrap_or_default();
    let count = updates.len();
    if count == 0 {
        return Ok(0);
    }

    let now = Utc::now();
    for update in updates {
        let title = update
            .series_title
            .unwrap_or_else(|| "New chapter available".to_string());
        let chapter = update.chapter_number.unwrap_or_default();
        let message = format!("Chapter {chapter} is now available.");
        let ev = NotifierEvent {
            id: format!(
                "{}-{}-{}",
                update.provider_manga_id.unwrap_or(0),
                chapter,
                now.timestamp_millis()
            ),
            event_type: "CHAPTER_RELEASE".to_string(),
            title: title.clone(),
            message: message.clone(),
            time: now.to_rfc3339(),
            timestamp: now.timestamp_millis(),
            read: false,
            provider: update.provider,
            provider_manga_id: update.provider_manga_id,
        };
        state.push(ev);
        show_notification(app, &title, &message);
    }

    let _ = app.emit("notifier-events", state.list());
    Ok(count)
}

pub fn show_notification(app: &AppHandle, title: &str, body: &str) {
    if let Err(err) = app.notification().builder().title(title).body(body).show() {
        app.state::<AppState>().logger.record(
            "warn",
            format!("Could not show a notification: {err}"),
            None,
        );
    }
}

/// Runs for the life of the app and follows the current settings.
pub fn spawn_notifier_loop(app: AppHandle, sidecar: SidecarSupervisor, notifier: NotifierState) {
    // Called from Tauri's `setup`, which runs outside any Tokio context.
    tauri::async_runtime::spawn(async move {
        let mut first = true;
        loop {
            let (enabled, base_minutes, jitter_minutes) = {
                let state = app.state::<AppState>();
                let settings = state.settings.lock().unwrap_or_else(|e| e.into_inner());
                (
                    settings.notifier_enabled,
                    settings.poll_base_minutes,
                    settings.poll_jitter_minutes,
                )
            };
            if !enabled {
                notifier.settings_changed.notified().await;
                first = true;
                continue;
            }

            let wait = if first {
                FIRST_CHECK_DELAY
            } else {
                let jitter = if jitter_minutes > 0 {
                    rand::thread_rng().gen_range(0..=jitter_minutes)
                } else {
                    0
                };
                Duration::from_secs((base_minutes.max(5) + jitter) as u64 * 60)
            };
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = notifier.settings_changed.notified() => continue,
            }
            first = false;

            if let Err(err) = check_chapters_once(&app, &sidecar, &notifier).await {
                app.state::<AppState>().logger.record("warn", err, None);
            }
        }
    });
}
