use crate::logging::DesktopLogger;
use crate::settings::{generate_secret_hex, resolve_downloads_dir, AppPaths, DesktopSettings};
use serde::Serialize;
use std::collections::VecDeque;
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex as AsyncMutex;

const PREFERRED_PORT: u16 = 3001;
const MAX_RESTARTS_IN_WINDOW: usize = 5;
const RESTART_WINDOW: Duration = Duration::from_secs(60);
/// How long the sidecar gets to close its database and browser. Its own deadline is shorter.
const STOP_GRACE: Duration = Duration::from_secs(7);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiStatusPayload {
    pub state: String,
    pub port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Tracks restart timestamps to enforce the hard cap of 5 restarts within 60 seconds.
pub struct RestartBudget {
    timestamps: VecDeque<Instant>,
    max_restarts: usize,
    window: Duration,
}

impl RestartBudget {
    pub fn new(max_restarts: usize, window: Duration) -> Self {
        Self {
            timestamps: VecDeque::new(),
            max_restarts,
            window,
        }
    }

    pub fn try_consume(&mut self, now: Instant) -> bool {
        while let Some(front) = self.timestamps.front() {
            if now.duration_since(*front) > self.window {
                self.timestamps.pop_front();
            } else {
                break;
            }
        }
        if self.timestamps.len() >= self.max_restarts {
            return false;
        }
        self.timestamps.push_back(now);
        true
    }

    pub fn reset(&mut self) {
        self.timestamps.clear();
    }
}

#[cfg(windows)]
struct WinJobObject(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for WinJobObject {}
#[cfg(windows)]
unsafe impl Sync for WinJobObject {}

#[cfg(windows)]
impl WinJobObject {
    fn create_kill_on_close() -> Option<Self> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                windows_sys::Win32::Foundation::CloseHandle(handle);
                return None;
            }
            Some(Self(handle))
        }
    }

    fn assign_pid(&self, pid: u32) -> bool {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
        };
        unsafe {
            let proc_handle = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if proc_handle.is_null() {
                return false;
            }
            let assigned = AssignProcessToJobObject(self.0, proc_handle) != 0;
            CloseHandle(proc_handle);
            assigned
        }
    }
}

#[cfg(windows)]
impl Drop for WinJobObject {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

pub struct SidecarRuntime {
    pub child: Option<Child>,
    pub port: u16,
    pub bind_host: String,
    pub lan_enabled: bool,
    pub lan_host: Option<String>,
    pub internal_token: String,
    pub running: bool,
    #[cfg(windows)]
    pub job: Option<WinJobObject>,
}

#[derive(Clone)]
pub struct SidecarSupervisor {
    paths: AppPaths,
    logger: DesktopLogger,
    http_client: reqwest::Client,
    runtime: Arc<Mutex<SidecarRuntime>>,
    restart_lock: Arc<AsyncMutex<()>>,
    restart_budget: Arc<Mutex<RestartBudget>>,
    /// True once the sidecar health probe succeeds; reset on stop/restart/crash.
    ready: Arc<AtomicBool>,
    /// One-way: once the app is closing, nothing may start the sidecar again.
    quitting: Arc<AtomicBool>,
    /// Bumped on every start, so only the newest crash watcher stays alive.
    generation: Arc<AtomicU64>,
}

impl SidecarSupervisor {
    pub fn new(paths: AppPaths, logger: DesktopLogger) -> Self {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .no_proxy()
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            paths,
            logger,
            http_client,
            runtime: Arc::new(Mutex::new(SidecarRuntime {
                child: None,
                port: PREFERRED_PORT,
                bind_host: "127.0.0.1".to_string(),
                lan_enabled: false,
                lan_host: None,
                internal_token: generate_secret_hex(32),
                running: false,
                #[cfg(windows)]
                job: None,
            })),
            restart_lock: Arc::new(AsyncMutex::new(())),
            restart_budget: Arc::new(Mutex::new(RestartBudget::new(
                MAX_RESTARTS_IN_WINDOW,
                RESTART_WINDOW,
            ))),
            ready: Arc::new(AtomicBool::new(false)),
            quitting: Arc::new(AtomicBool::new(false)),
            generation: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn api_url(&self) -> String {
        let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        format!("http://127.0.0.1:{}", guard.port)
    }

    pub fn probe_url(&self) -> String {
        let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        let host = if guard.bind_host == "0.0.0.0" {
            "127.0.0.1"
        } else {
            guard.bind_host.as_str()
        };
        format!("http://{host}:{}/health", guard.port)
    }

    pub fn internal_token(&self) -> String {
        self.runtime
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .internal_token
            .clone()
    }

    pub fn port(&self) -> u16 {
        self.runtime.lock().unwrap_or_else(|e| e.into_inner()).port
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::SeqCst)
    }

    pub fn lan_state(&self) -> (bool, Option<String>, u16, bool) {
        let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        (guard.lan_enabled, guard.lan_host.clone(), guard.port, guard.running)
    }

    pub fn set_lan_config(&self, enabled: bool, host: Option<String>) {
        let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
        guard.lan_enabled = enabled;
        guard.lan_host = host
            .map(|h| h.trim().to_string())
            .filter(|h| !h.is_empty());
        guard.bind_host = if enabled {
            "0.0.0.0".to_string()
        } else {
            "127.0.0.1".to_string()
        };
    }

    pub async fn start_or_restart(
        &self,
        app: &AppHandle,
        settings: &DesktopSettings,
        ui_dir: Option<PathBuf>,
    ) -> Result<(), String> {
        let _guard = self.restart_lock.lock().await;
        self.start_locked(app, settings, ui_dir).await
    }

    async fn start_locked(
        &self,
        app: &AppHandle,
        settings: &DesktopSettings,
        ui_dir: Option<PathBuf>,
    ) -> Result<(), String> {
        if self.quitting.load(Ordering::SeqCst) {
            return Err("ManVerse is closing".to_string());
        }
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.stop_locked().await;

        let (lan_enabled, lan_host, bind_host) = {
            let guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            (
                guard.lan_enabled,
                guard.lan_host.clone(),
                guard.bind_host.clone(),
            )
        };

        let port = pick_free_port_with_retry(
            &bind_host,
            PREFERRED_PORT,
            10,
            Duration::from_millis(100),
            &self.quitting,
        )
        .await
        .map_err(|e| format!("Failed to select free port: {e}"))?;
        let internal_token = self.internal_token();
        let jwt_secret = settings
            .jwt_secret
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| generate_secret_hex(32));

        let sidecar_bin = resolve_sidecar_binary()
            .ok_or_else(|| "Compiled sidecar binary manverse-api not found".to_string())?;
        let download_path = resolve_downloads_dir(&self.paths, settings);

        let mut cmd = Command::new(&sidecar_bin);
        // The pipe stays open inside `Child` for as long as we live; see api/src/sidecar.ts.
        cmd.stdin(Stdio::piped())
            .env("MANVERSE_EXIT_ON_STDIN_CLOSE", "true")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .env("NODE_ENV", "production")
            .env("PORT", port.to_string())
            .env("MANVERSE_API_HOST", &bind_host)
            .env("MANVERSE_DATA_DIR", &self.paths.data_dir)
            .env("MANVERSE_CONFIG_DIR", &self.paths.config_dir)
            .env("MANVERSE_CACHE_DIR", &self.paths.cache_dir)
            .env("MANVERSE_LOG_DIR", &self.paths.log_dir)
            .env("MANVERSE_DOWNLOAD_PATH", &download_path)
            .env("MANVERSE_INTERNAL_TOKEN", &internal_token)
            .env("JWT_SECRET", &jwt_secret);

        // The sidecar inherits MANVERSE_SOLVER; a compile-time value or "auto" is the fallback
        // (docs/solver-plugins.md).
        if std::env::var_os("MANVERSE_SOLVER").is_none() {
            let solver = option_env!("MANVERSE_SOLVER").unwrap_or("auto");
            cmd.env("MANVERSE_SOLVER", solver);
        }

        if let Some(id) = settings.anilist_client_id.as_deref() {
            cmd.env("ANILIST_CLIENT_ID", id);
        }
        if let Some(secret) = settings.anilist_client_secret.as_deref() {
            cmd.env("ANILIST_CLIENT_SECRET", secret);
        }
        if let Some(redirect) = settings.anilist_redirect_uri.as_deref() {
            cmd.env("ANILIST_REDIRECT_URI", redirect);
        }
        let mut cors_origins = vec![
            "tauri://localhost".to_string(),
            "https://tauri.localhost".to_string(),
            "http://tauri.localhost".to_string(),
            "http://localhost:3000".to_string(),
            "http://127.0.0.1:3000".to_string(),
        ];

        if lan_enabled {
            cmd.env("MANVERSE_LAN_ENABLED", "true");
            let ui_ok = ui_dir
                .as_ref()
                .is_some_and(|p| p.join("index.html").is_file());
            if ui_ok {
                if let Some(dir) = ui_dir.as_ref() {
                    cmd.env("MANVERSE_SERVE_UI", "true");
                    cmd.env("MANVERSE_UI_DIR", dir);
                }
            } else {
                self.logger.record(
                    "warn",
                    "LAN access is enabled, but built UI assets were not found; LAN UI requests will return 404",
                    None,
                );
            }

            let advertised = crate::lan::build_lan_info(true, lan_host.clone(), port, true, ui_ok);
            if let Some((origin, host)) = crate::lan::extract_origin_and_host(&advertised.api_url) {
                if !cors_origins.iter().any(|existing| existing == &origin) {
                    cors_origins.push(origin.clone());
                }
                cmd.env("FRONTEND_URL", &origin);
                let is_ip = host.parse::<std::net::IpAddr>().is_ok();
                let is_loopback = matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1");
                if !is_ip && !is_loopback {
                    cmd.env("TRUST_PROXY", "true");
                    cmd.env("ALLOWED_HOSTS", &host);
                }
            }
        }
        cmd.env("CORS_ORIGIN", cors_origins.join(","));

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        #[cfg(unix)]
        {
            cmd.process_group(0);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn sidecar {}: {e}", sidecar_bin.display()))?;

        #[cfg(windows)]
        let job = {
            let j = WinJobObject::create_kill_on_close();
            if let (Some(ref job_obj), Some(pid)) = (&j, child.id()) {
                if !job_obj.assign_pid(pid) {
                    self.logger
                        .record("warn", "Failed to assign sidecar PID to Win32 Job Object", None);
                }
            }
            j
        };

        if let Some(stdout) = child.stdout.take() {
            let logger = self.logger.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    logger.record("info", format!("[api] {line}"), None);
                }
            });
        }

        if let Some(stderr) = child.stderr.take() {
            let logger = self.logger.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    logger.record("warn", format!("[api:err] {line}"), None);
                }
            });
        }

        {
            let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            guard.child = Some(child);
            guard.port = port;
            guard.internal_token = internal_token;
            guard.running = false;
            #[cfg(windows)]
            {
                guard.job = job;
            }
        }

        let probe_url = self.probe_url();
        let ready = wait_for_health(
            &self.http_client,
            &probe_url,
            Duration::from_secs(20),
            &self.quitting,
        )
        .await;
        if ready {
            {
                let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
                guard.running = true;
            }
            self.ready.store(true, Ordering::SeqCst);
            let _ = app.emit(
                "manverse:api-status",
                ApiStatusPayload {
                    state: "ready".into(),
                    port,
                    message: None,
                },
            );
            self.logger.record(
                "info",
                format!("Sidecar API ready on {probe_url}"),
                None,
            );
            self.spawn_crash_watcher(app.clone(), settings.clone(), ui_dir, generation);
            Ok(())
        } else {
            self.stop_locked().await;
            let msg = format!("Sidecar API failed healthcheck at {probe_url}");
            let _ = app.emit(
                "manverse:api-status",
                ApiStatusPayload {
                    state: "crashed".into(),
                    port,
                    message: Some(msg.clone()),
                },
            );
            Err(msg)
        }
    }

    fn spawn_crash_watcher(
        &self,
        app: AppHandle,
        settings: DesktopSettings,
        ui_dir: Option<PathBuf>,
        generation: u64,
    ) {
        let supervisor = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                if !supervisor.is_current(generation) {
                    return;
                }
                let exited = {
                    let mut guard = supervisor.runtime.lock().unwrap_or_else(|e| e.into_inner());
                    match guard.child.as_mut() {
                        Some(child) => matches!(child.try_wait(), Ok(Some(_)) | Err(_)),
                        None => false,
                    }
                };
                if exited {
                    break;
                }
            }
            supervisor.recover(&app, &settings, ui_dir, generation).await;
        });
    }

    fn is_current(&self, generation: u64) -> bool {
        !self.quitting.load(Ordering::SeqCst) && self.generation.load(Ordering::SeqCst) == generation
    }

    /// Restarts a crashed sidecar until it comes up, the budget runs out or we are superseded.
    async fn recover(
        &self,
        app: &AppHandle,
        settings: &DesktopSettings,
        ui_dir: Option<PathBuf>,
        mut generation: u64,
    ) {
        loop {
            let guard = self.restart_lock.lock().await;
            if !self.is_current(generation) {
                return;
            }
            self.ready.store(false, Ordering::SeqCst);
            self.runtime.lock().unwrap_or_else(|e| e.into_inner()).running = false;

            let allowed = self
                .restart_budget
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .try_consume(Instant::now());
            if !allowed {
                self.logger.record(
                    "error",
                    "Sidecar crash restart cap reached (5 restarts within 60s); halting auto-restart",
                    None,
                );
                let _ = app.emit(
                    "manverse:api-status",
                    ApiStatusPayload {
                        state: "crashed".into(),
                        port: self.port(),
                        message: Some(
                            "The local API crashed repeatedly (5 times in 60s). Check desktop logs and click Retry.".into(),
                        ),
                    },
                );
                return;
            }

            self.logger
                .record("warn", "Sidecar exited unexpectedly; restarting...", None);
            // A successful start spawns its own watcher.
            if self.start_locked(app, settings, ui_dir.clone()).await.is_ok() {
                return;
            }
            generation = self.generation.load(Ordering::SeqCst);
            drop(guard);
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    /// Final stop, for quitting or restarting the whole app.
    pub async fn stop(&self) {
        // Set before waiting for the lock, so a start in progress gives up early.
        self.quitting.store(true, Ordering::SeqCst);
        let _guard = self.restart_lock.lock().await;
        self.stop_locked().await;
    }

    async fn stop_locked(&self) {
        self.ready.store(false, Ordering::SeqCst);
        let maybe_child = {
            let mut guard = self.runtime.lock().unwrap_or_else(|e| e.into_inner());
            guard.running = false;
            guard.child.take()
        };

        if let Some(mut child) = maybe_child {
            // Closing stdin asks the sidecar to shut down cleanly on every platform.
            drop(child.stdin.take());
            #[cfg(unix)]
            if let Some(pid) = child.id() {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGTERM);
                }
            }
            if tokio::time::timeout(STOP_GRACE, child.wait()).await.is_err() {
                self.logger
                    .record("warn", "Sidecar did not stop in time; forcing it", None);
                #[cfg(unix)]
                if let Some(pid) = child.id() {
                    unsafe {
                        libc::kill(-(pid as i32), libc::SIGKILL);
                    }
                }
                let _ = child.kill().await;
            }
        }

        // Dropping the Win32 Job Object kills anything left of the sidecar tree.
        #[cfg(windows)]
        {
            self.runtime.lock().unwrap_or_else(|e| e.into_inner()).job = None;
        }
    }
}

pub fn pick_free_port(bind_host: &str, preferred: u16) -> std::io::Result<u16> {
    if let Ok(listener) = TcpListener::bind((bind_host, preferred)) {
        return Ok(listener.local_addr()?.port());
    }
    let fallback = TcpListener::bind((bind_host, 0))?;
    Ok(fallback.local_addr()?.port())
}

async fn pick_free_port_with_retry(
    bind_host: &str,
    preferred: u16,
    attempts: usize,
    delay: Duration,
    quitting: &AtomicBool,
) -> std::io::Result<u16> {
    let max_attempts = attempts.max(1);
    for attempt in 0..max_attempts {
        if let Ok(listener) = TcpListener::bind((bind_host, preferred)) {
            return Ok(listener.local_addr()?.port());
        }
        if attempt + 1 < max_attempts && !quitting.load(Ordering::SeqCst) {
            tokio::time::sleep(delay).await;
        }
    }
    let fallback = TcpListener::bind((bind_host, 0))?;
    Ok(fallback.local_addr()?.port())
}

async fn wait_for_health(
    client: &reqwest::Client,
    url: &str,
    max_wait: Duration,
    quitting: &AtomicBool,
) -> bool {
    const BACKOFF_MS: [u64; 4] = [25, 50, 100, 250];
    let mut attempt: usize = 0;
    let deadline = Instant::now() + max_wait;
    while Instant::now() < deadline && !quitting.load(Ordering::SeqCst) {
        if let Ok(res) = client.get(url).send().await {
            if res.status().is_success() {
                return true;
            }
        }
        let delay_ms = BACKOFF_MS[attempt.min(BACKOFF_MS.len() - 1)];
        attempt = attempt.saturating_add(1);
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
    }
    false
}

fn resolve_sidecar_binary() -> Option<PathBuf> {
    let exe_name = if cfg!(target_os = "windows") {
        "manverse-api.exe"
    } else {
        "manverse-api"
    };

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(parent) = current_exe.parent() {
            let sibling = parent.join(exe_name);
            if sibling.exists() {
                return Some(sibling);
            }
        }
    }

    let triple_name = if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        "manverse-api-x86_64-pc-windows-msvc.exe"
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        "manverse-api-x86_64-unknown-linux-gnu"
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        "manverse-api-aarch64-unknown-linux-gnu"
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        "manverse-api-aarch64-apple-darwin"
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        "manverse-api-x86_64-apple-darwin"
    } else {
        exe_name
    };

    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(triple_name);
    if dev_path.exists() {
        return Some(dev_path);
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restart_budget_caps_at_five_within_window() {
        let mut budget = RestartBudget::new(5, Duration::from_secs(60));
        let t0 = Instant::now();
        for i in 0..5 {
            assert!(budget.try_consume(t0 + Duration::from_secs(i)));
        }
        assert!(!budget.try_consume(t0 + Duration::from_secs(10)));
        // After the 60s window expires, restarts are allowed again.
        assert!(budget.try_consume(t0 + Duration::from_secs(65)));
    }

    #[test]
    fn pick_free_port_returns_valid_non_zero_port() {
        let occupied = TcpListener::bind(("127.0.0.1", 0)).expect("bind temp");
        let busy_port = occupied.local_addr().unwrap().port();
        let chosen = pick_free_port("127.0.0.1", busy_port).expect("pick free");
        assert_ne!(chosen, 0);
        assert_ne!(chosen, busy_port);
    }

    #[tokio::test]
    async fn pick_free_port_with_retry_reclaims_released_preferred_port() {
        let occupied = TcpListener::bind(("127.0.0.1", 0)).expect("bind temp");
        let target_port = occupied.local_addr().unwrap().port();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(25)).await;
            drop(occupied);
        });
        let quitting = AtomicBool::new(false);
        let chosen = pick_free_port_with_retry(
            "127.0.0.1",
            target_port,
            10,
            Duration::from_millis(15),
            &quitting,
        )
        .await
        .expect("reclaim preferred port");
        assert_eq!(chosen, target_port);
    }
}
