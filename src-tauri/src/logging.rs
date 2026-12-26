use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const MAX_EVENTS: usize = 500;
const MAX_BYTES: u64 = 5 * 1024 * 1024;
const MAX_FILES: usize = 5;
const WRITER_QUEUE_CAPACITY: usize = 512;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopLogEvent {
    pub id: String,
    pub ts: String,
    pub level: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopLogStatus {
    pub enabled: bool,
    pub log_file: Option<String>,
    pub log_dir: String,
    pub size_bytes: u64,
    pub max_bytes: u64,
    pub max_files: usize,
    pub event_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopCrashStatus {
    pub crash_dump_dir: String,
    pub crash_report_count: usize,
    pub last_crash_time: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportBundleResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

enum LogMessage {
    Write(String),
    Flush(SyncSender<()>),
}

struct LoggerInner {
    enabled: bool,
    events: VecDeque<DesktopLogEvent>,
    seq: u64,
}

#[derive(Clone)]
pub struct DesktopLogger {
    log_dir: PathBuf,
    inner: Arc<Mutex<LoggerInner>>,
    tx: Option<SyncSender<LogMessage>>,
}

impl DesktopLogger {
    pub fn new(log_dir: PathBuf) -> Self {
        let (tx, rx) = sync_channel::<LogMessage>(WRITER_QUEUE_CAPACITY);
        let writer_dir = log_dir.clone();
        let spawned = thread::Builder::new()
            .name("manverse-logger".to_string())
            .spawn(move || {
                let mut writer = LogFileWriter::new(writer_dir);
                while let Ok(first) = rx.recv() {
                    let mut flush_waiters = Vec::new();
                    let mut handle_msg = |msg: LogMessage| match msg {
                        LogMessage::Write(line) => {
                            let _ = writer.write_line(&line);
                        }
                        LogMessage::Flush(done) => {
                            flush_waiters.push(done);
                        }
                    };
                    handle_msg(first);
                    while let Ok(next) = rx.try_recv() {
                        handle_msg(next);
                    }
                    writer.flush();
                    for done in flush_waiters {
                        let _ = done.send(());
                    }
                }
            });

        Self {
            log_dir,
            inner: Arc::new(Mutex::new(LoggerInner {
                enabled: true,
                events: VecDeque::with_capacity(MAX_EVENTS),
                seq: 0,
            })),
            tx: spawned.ok().map(|_| tx),
        }
    }

    /// Waits briefly for queued log writes to be flushed by the background writer thread.
    pub fn flush(&self) {
        if let Some(tx) = &self.tx {
            let (done_tx, done_rx) = sync_channel(1);
            if tx.try_send(LogMessage::Flush(done_tx)).is_ok() {
                let _ = done_rx.recv_timeout(Duration::from_secs(2));
            }
        }
    }

    pub fn log_dir(&self) -> &Path {
        &self.log_dir
    }

    pub fn log_file(&self) -> PathBuf {
        self.log_dir.join("desktop.log")
    }

    pub fn crash_dir(&self) -> PathBuf {
        self.log_dir.join("crashes")
    }

    pub fn record(&self, level: &str, message: impl Into<String>, data: Option<Value>) {
        let sanitized_msg = redact_sensitive(&message.into());
        let sanitized_data = data.map(redact_json_value);
        let ts = Utc::now().to_rfc3339();

        let maybe_event = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.seq += 1;
            let ev = DesktopLogEvent {
                id: format!("evt-{}", guard.seq),
                ts,
                level: level.to_string(),
                message: sanitized_msg,
                data: sanitized_data,
            };
            if guard.events.len() >= MAX_EVENTS {
                guard.events.pop_front();
            }
            let queued = if guard.enabled {
                Some(ev.clone())
            } else {
                None
            };
            guard.events.push_back(ev);
            queued
        };

        if let (Some(event), Some(tx)) = (maybe_event, &self.tx) {
            let line = serde_json::to_string(&event).unwrap_or_else(|_| "{}".to_string());
            // Drop when the bounded queue is full so UI and Tokio workers never block on disk I/O.
            let _ = tx.try_send(LogMessage::Write(line));
        }
    }

    pub fn status(&self) -> DesktopLogStatus {
        let log_file = self.log_file();
        let size_bytes = fs::metadata(&log_file).map(|m| m.len()).unwrap_or(0);
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        DesktopLogStatus {
            enabled: guard.enabled,
            log_file: if guard.enabled {
                Some(log_file.to_string_lossy().into_owned())
            } else {
                None
            },
            log_dir: self.log_dir.to_string_lossy().into_owned(),
            size_bytes,
            max_bytes: MAX_BYTES,
            max_files: MAX_FILES,
            event_count: guard.events.len(),
        }
    }

    pub fn events(&self, limit: usize) -> Vec<DesktopLogEvent> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .events
            .iter()
            .rev()
            .take(limit.max(1).min(MAX_EVENTS))
            .cloned()
            .collect()
    }

    pub fn set_enabled(&self, enabled: bool) -> DesktopLogStatus {
        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.enabled = enabled;
        }
        self.status()
    }

    pub fn clear(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.events.clear();
    }

    pub fn crash_status(&self) -> DesktopCrashStatus {
        let dir = self.crash_dir();
        let mut count = 0usize;
        let mut latest: Option<std::time::SystemTime> = None;

        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        count += 1;
                        if let Ok(modified) = meta.modified() {
                            if latest.map(|prev| modified > prev).unwrap_or(true) {
                                latest = Some(modified);
                            }
                        }
                    }
                }
            }
        }

        DesktopCrashStatus {
            crash_dump_dir: dir.to_string_lossy().into_owned(),
            crash_report_count: count,
            last_crash_time: latest.map(|t| chrono::DateTime::<Utc>::from(t).to_rfc3339()),
        }
    }

    pub fn export_support_bundle(&self, renderer_bundle: Value) -> SupportBundleResult {
        self.flush();
        if let Err(err) = fs::create_dir_all(&self.log_dir) {
            return SupportBundleResult {
                ok: false,
                path: None,
                error: Some(err.to_string()),
            };
        }

        let stamp = Utc::now().format("%Y%m%d-%H%M%S");
        let zip_path = self.log_dir.join(format!("manverse-support-{stamp}.zip"));

        let write_result = (|| -> Result<(), String> {
            let file = fs::File::create(&zip_path).map_err(|e| e.to_string())?;
            let mut zip = ZipWriter::new(file);
            let options = SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);

            let events_json =
                serde_json::to_string_pretty(&self.events(MAX_EVENTS)).map_err(|e| e.to_string())?;
            zip.start_file("desktop-events.json", options)
                .map_err(|e| e.to_string())?;
            zip.write_all(events_json.as_bytes())
                .map_err(|e| e.to_string())?;

            let redacted_renderer = redact_json_value(renderer_bundle);
            let renderer_json =
                serde_json::to_string_pretty(&redacted_renderer).map_err(|e| e.to_string())?;
            zip.start_file("renderer-bundle.json", options)
                .map_err(|e| e.to_string())?;
            zip.write_all(renderer_json.as_bytes())
                .map_err(|e| e.to_string())?;

            let log_file = self.log_file();
            if log_file.exists() {
                if let Ok(contents) = fs::read_to_string(&log_file) {
                    zip.start_file("desktop.log", options)
                        .map_err(|e| e.to_string())?;
                    zip.write_all(redact_sensitive(&contents).as_bytes())
                        .map_err(|e| e.to_string())?;
                }
            }

            zip.finish().map_err(|e| e.to_string())?;
            Ok(())
        })();

        match write_result {
            Ok(()) => SupportBundleResult {
                ok: true,
                path: Some(zip_path.to_string_lossy().into_owned()),
                error: None,
            },
            Err(err) => SupportBundleResult {
                ok: false,
                path: None,
                error: Some(err),
            },
        }
    }
}

struct LogFileWriter {
    log_dir: PathBuf,
    log_file: PathBuf,
    writer: Option<BufWriter<File>>,
    written_bytes: u64,
}

impl LogFileWriter {
    fn new(log_dir: PathBuf) -> Self {
        // Create log directory off the UI/async worker threads; ignore errors if unavailable.
        let _ = fs::create_dir_all(&log_dir);
        let log_file = log_dir.join("desktop.log");
        Self {
            log_dir,
            log_file,
            writer: None,
            written_bytes: 0,
        }
    }

    fn write_line(&mut self, line: &str) -> std::io::Result<()> {
        if self.written_bytes > MAX_BYTES {
            self.rotate();
        }
        if self.writer.is_none() {
            fs::create_dir_all(&self.log_dir)?;
            let existing_size = fs::metadata(&self.log_file).map(|m| m.len()).unwrap_or(0);
            if existing_size > MAX_BYTES {
                self.rotate_files();
                self.written_bytes = 0;
            } else {
                self.written_bytes = existing_size;
            }
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.log_file)?;
            self.writer = Some(BufWriter::new(file));
        }

        let writer = self.writer.as_mut().expect("writer initialized");
        let write_result = (|| -> std::io::Result<()> {
            writer.write_all(line.as_bytes())?;
            writer.write_all(b"\n")?;
            Ok(())
        })();
        if write_result.is_err() {
            self.writer = None;
            return write_result;
        }
        self.written_bytes = self.written_bytes.saturating_add(line.len() as u64 + 1);
        Ok(())
    }

    fn flush(&mut self) {
        if let Some(writer) = self.writer.as_mut() {
            if writer.flush().is_err() {
                self.writer = None;
            }
        }
    }

    fn rotate(&mut self) {
        if let Some(mut writer) = self.writer.take() {
            let _ = writer.flush();
        }
        self.rotate_files();
        self.written_bytes = 0;
    }

    fn rotate_files(&self) {
        for i in (1..MAX_FILES).rev() {
            let from = self.log_dir.join(format!("desktop.log.{i}"));
            let to = self.log_dir.join(format!("desktop.log.{}", i + 1));
            if from.exists() {
                // Ignore transient Windows AV/reader locks during rotation.
                let _ = fs::rename(&from, &to);
            }
        }
        let _ = fs::rename(&self.log_file, self.log_dir.join("desktop.log.1"));
    }
}

pub fn redact_sensitive(input: &str) -> String {
    let mut out = input.to_string();
    for marker in ["JWT_SECRET=", "MANVERSE_INTERNAL_TOKEN=", "ANILIST_CLIENT_SECRET=", "Bearer "] {
        let mut search_start = 0;
        while let Some(pos) = out[search_start..].find(marker) {
            let abs = search_start + pos + marker.len();
            let end = out[abs..]
                .find(|c: char| c.is_whitespace() || c == ',' || c == '"' || c == '\'')
                .map(|offset| abs + offset)
                .unwrap_or(out.len());
            out.replace_range(abs..end, "[REDACTED]");
            search_start = abs + "[REDACTED]".len();
        }
    }
    out
}

fn redact_json_value(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut next = serde_json::Map::new();
            for (k, v) in map {
                let lowered = k.to_lowercase();
                if lowered.contains("secret")
                    || lowered.contains("token")
                    || lowered.contains("password")
                    || lowered.contains("authorization")
                {
                    next.insert(k, Value::String("[REDACTED]".into()));
                } else {
                    next.insert(k, redact_json_value(v));
                }
            }
            Value::Object(next)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(redact_json_value).collect()),
        Value::String(s) => Value::String(redact_sensitive(&s)),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_and_secrets_in_text_and_json() {
        let text = "Authorization: Bearer abc123def JWT_SECRET=supersecret";
        let redacted = redact_sensitive(text);
        assert!(!redacted.contains("abc123def"));
        assert!(!redacted.contains("supersecret"));
        assert!(redacted.contains("[REDACTED]"));

        let obj = serde_json::json!({
            "anilistClientSecret": "top-secret",
            "nested": { "internalToken": "xyz" },
            "ok": true
        });
        let redacted_obj = redact_json_value(obj);
        assert_eq!(redacted_obj["anilistClientSecret"], "[REDACTED]");
        assert_eq!(redacted_obj["nested"]["internalToken"], "[REDACTED]");
        assert_eq!(redacted_obj["ok"], true);
    }

    #[test]
    fn writes_enabled_events_async_and_flushes_to_disk() {
        let dir = std::env::temp_dir().join(format!(
            "manverse-logger-test-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let logger = DesktopLogger::new(dir.clone());
        logger.record("info", "hello async world", None);
        logger.flush();

        let contents = fs::read_to_string(logger.log_file()).expect("log file should exist");
        assert!(contents.contains("hello async world"));
        assert_eq!(logger.events(10).len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ignores_unwritable_log_dir_without_panicking() {
        // Create a regular file so using it as a directory fails create_dir_all cleanly.
        let file_path = std::env::temp_dir().join(format!(
            "manverse-logger-file-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        fs::write(&file_path, b"not a dir").expect("create sentinel file");

        let logger = DesktopLogger::new(file_path.join("nested"));
        logger.record("warn", "should stay in memory", None);
        logger.flush();
        assert_eq!(logger.events(10).len(), 1);

        let _ = fs::remove_file(&file_path);
    }
}
