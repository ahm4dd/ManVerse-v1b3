export type DesktopSettings = {
  notifierEnabled: boolean;
  launchOnStartup: boolean;
  pollBaseMinutes: number;
  pollJitterMinutes: number;
  jwtSecret?: string;
  anilistClientId?: string;
  anilistClientSecret?: string;
  anilistRedirectUri?: string;
  downloadPath?: string;
};

export type UpdateStatus = {
  state: 'idle' | 'checking' | 'available' | 'downloaded' | 'error' | 'managed';
  version: string | null;
  message: string | null;
  checkedAt?: string | null;
};

export type NotifierEvent = {
  id: string;
  type: 'CHAPTER_RELEASE';
  title: string;
  message: string;
  time: string;
  timestamp?: number;
  read: boolean;
  provider?: string;
  providerMangaId?: number;
};

export type DesktopWindowState = {
  isMaximized: boolean;
};

export interface BootstrapState {
  apiUrl: string;
  internalToken: string;
  apiReady: boolean;
  isMaximized: boolean;
  authToken: string | null;
  lanEnabled: boolean;
}

export type ApiStatusPayload = {
  state: 'ready' | 'crashed' | (string & {});
  port?: number | null;
  message?: string | null;
};

export type DesktopLogStatus = {
  enabled: boolean;
  logFile: string | null;
  logDir: string;
  sizeBytes: number;
  maxBytes: number;
  maxFiles: number;
  eventCount: number;
};

export type DesktopLogEvent = {
  id: string;
  ts: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  data?: Record<string, unknown> | null;
};

export type DesktopCrashStatus = {
  crashDumpDir: string;
  crashReportCount: number;
  lastCrashTime: string | null;
};

export type SupportBundleResult = {
  ok: boolean;
  path?: string;
  error?: string;
};

export type LanAddress = {
  address: string;
  family: 'IPv4' | 'IPv6';
  name: string;
};

export type LanAccessInfo = {
  enabled: boolean;
  host: string | null;
  uiPort: number;
  apiPort: number;
  uiUrl: string;
  apiUrl: string;
  bindHost: string;
  addresses: LanAddress[];
  uiRunning: boolean;
  apiRunning: boolean;
};

export type LanHealth = {
  api: boolean;
  ui: boolean;
};

type DesktopBridge = {
  apiUrl?: string;
  internalToken?: string;
  getSettings: () => Promise<DesktopSettings>;
  updateSetting: (key: keyof DesktopSettings, value: unknown) => Promise<DesktopSettings>;
  updateSettings?: (patch: Partial<DesktopSettings>) => Promise<DesktopSettings>;
  getUpdateStatus?: () => Promise<UpdateStatus>;
  checkForUpdates?: () => Promise<{ ok: boolean; reason?: string }>;
  installUpdate?: () => Promise<{ ok: boolean }>;
  onUpdateStatus?: (callback: (status: UpdateStatus) => void) => () => void;
  getNotifierEvents?: () => Promise<NotifierEvent[]>;
  markAllNotifierRead?: () => Promise<NotifierEvent[]>;
  onNotifierEvents?: (callback: (events: NotifierEvent[]) => void) => () => void;
  consumeAuthToken?: () => Promise<string | null>;
  log?: (payload: { message: string; data?: Record<string, unknown> | null }) => Promise<{ ok: boolean }>;
  getDesktopLogStatus?: () => Promise<DesktopLogStatus>;
  getDesktopLogEvents?: (limit: number) => Promise<DesktopLogEvent[]>;
  setDesktopLogEnabled?: (enabled: boolean) => Promise<DesktopLogStatus>;
  clearDesktopLogBuffer?: () => Promise<{ ok: boolean }>;
  openDesktopLogFolder?: () => Promise<{ ok: boolean }>;
  getDesktopCrashStatus?: () => Promise<DesktopCrashStatus>;
  openDesktopCrashFolder?: () => Promise<{ ok: boolean }>;
  exportSupportBundle?: (rendererBundle: unknown) => Promise<SupportBundleResult>;
  minimizeWindow?: () => Promise<{ ok: boolean }>;
  toggleMaximize?: () => Promise<{ ok: boolean; isMaximized: boolean }>;
  closeWindow?: () => Promise<{ ok: boolean }>;
  restartApp?: () => Promise<{ ok: boolean }>;
  clearAniListSession?: () => Promise<{ ok: boolean }>;
  getWindowState?: () => Promise<DesktopWindowState>;
  onWindowState?: (callback: (state: DesktopWindowState) => void) => () => void;
  onApiStatus?: (callback: (status: ApiStatusPayload) => void) => () => void;
  onAuthCallback?: (callback: (tokenOrCode: string) => void) => () => void;
  getLanInfo?: () => Promise<LanAccessInfo>;
  setLanAccess?: (payload: { enabled: boolean; host?: string | null }) => Promise<LanAccessInfo>;
  checkLanHealth?: (payload: { host?: string | null }) => Promise<LanHealth>;
  getDownloadsPath?: () => Promise<string | null>;
  openDownloadsFolder?: () => Promise<{ ok: boolean } | void>;
  revealDownloadFile?: (relativePath: string) => Promise<{ ok: boolean } | void>;
  pickDownloadsFolder?: () => Promise<string | null>;
};

type WindowWithManverseBridge = Window & {
  manverse?: DesktopBridge;
  __TAURI_INTERNALS__?: unknown;
};

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function getLegacyBridge(): DesktopBridge | null {
  if (typeof window === 'undefined') return null;
  return (window as WindowWithManverseBridge).manverse ?? null;
}

let coreModulePromise: Promise<typeof import('@tauri-apps/api/core')> | null = null;
let eventModulePromise: Promise<typeof import('@tauri-apps/api/event')> | null = null;
let windowModulePromise: Promise<typeof import('@tauri-apps/api/window')> | null = null;

function getCoreModule() {
  if (!coreModulePromise) {
    coreModulePromise = import('@tauri-apps/api/core').catch((err) => {
      coreModulePromise = null;
      throw err;
    });
  }
  return coreModulePromise;
}

function getEventModule() {
  if (!eventModulePromise) {
    eventModulePromise = import('@tauri-apps/api/event').catch((err) => {
      eventModulePromise = null;
      throw err;
    });
  }
  return eventModulePromise;
}

function getWindowModule() {
  if (!windowModulePromise) {
    windowModulePromise = import('@tauri-apps/api/window').catch((err) => {
      windowModulePromise = null;
      throw err;
    });
  }
  return windowModulePromise;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await getCoreModule();
  return invoke<T>(cmd, args);
}

function tauriListen<T>(eventName: string, callback: (payload: T) => void): () => void {
  let active = true;
  let unlistenFn: (() => void) | null = null;
  void getEventModule()
    .then(({ listen }) => {
      if (!active) return;
      return listen<T>(eventName, (event) => {
        callback(event.payload);
      });
    })
    .then((unlisten) => {
      if (!unlisten) return;
      if (!active) {
        unlisten();
      } else {
        unlistenFn = unlisten;
      }
    })
    .catch(() => {
      // Ignore listener setup errors outside a live Tauri webview.
    });
  return () => {
    active = false;
    unlistenFn?.();
  };
}

const bridge = getLegacyBridge();

export const desktopApi = {
  isAvailable: Boolean(isTauriRuntime() || (bridge?.getSettings && bridge?.updateSetting)),
  getBootstrapState: async (): Promise<BootstrapState | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<BootstrapState>('get_bootstrap_state');
      } catch {
        return null;
      }
    }
    return null;
  },
  getApiUrl: async (): Promise<string | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<string | null>('get_api_url');
      } catch {
        return null;
      }
    }
    return getLegacyBridge()?.apiUrl ?? null;
  },
  getInternalToken: async (): Promise<string | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<string | null>('get_internal_token');
      } catch {
        return null;
      }
    }
    return getLegacyBridge()?.internalToken ?? null;
  },
  getSettings: async (): Promise<DesktopSettings> => {
    if (isTauriRuntime()) {
      return tauriInvoke<DesktopSettings>('get_settings');
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getSettings) {
      throw new Error('Desktop bridge unavailable');
    }
    return legacy.getSettings();
  },
  updateSetting: async (
    key: keyof DesktopSettings,
    value: unknown,
  ): Promise<DesktopSettings> => {
    if (isTauriRuntime()) {
      return tauriInvoke<DesktopSettings>('update_settings', { patch: { [key]: value } });
    }
    const legacy = getLegacyBridge();
    if (!legacy?.updateSetting) {
      throw new Error('Desktop bridge unavailable');
    }
    return legacy.updateSetting(key, value);
  },
  updateSettings: async (patch: Partial<DesktopSettings>): Promise<DesktopSettings> => {
    if (isTauriRuntime()) {
      return tauriInvoke<DesktopSettings>('update_settings', { patch });
    }
    const legacy = getLegacyBridge();
    if (legacy?.updateSettings) {
      return legacy.updateSettings(patch);
    }
    if (!legacy?.updateSetting) {
      throw new Error('Desktop bridge unavailable');
    }
    const entries = Object.entries(patch) as Array<[keyof DesktopSettings, unknown]>;
    let next: DesktopSettings | null = null;
    for (const [key, value] of entries) {
      next = await legacy.updateSetting(key, value);
    }
    if (!next) {
      return legacy.getSettings();
    }
    return next;
  },
  getUpdateStatus: async (): Promise<UpdateStatus | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<UpdateStatus | null>('get_update_status');
      } catch {
        return null;
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getUpdateStatus) return null;
    return legacy.getUpdateStatus();
  },
  checkForUpdates: async (): Promise<{ ok: boolean; reason?: string } | null> => {
    if (isTauriRuntime()) {
      return tauriInvoke<{ ok: boolean; reason?: string }>('check_for_updates');
    }
    const legacy = getLegacyBridge();
    if (!legacy?.checkForUpdates) return null;
    return legacy.checkForUpdates();
  },
  installUpdate: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('install_update');
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.installUpdate) {
      throw new Error('Desktop bridge unavailable');
    }
    await legacy.installUpdate();
  },
  onUpdateStatus: (callback: (status: UpdateStatus) => void): (() => void) => {
    if (isTauriRuntime()) {
      return tauriListen<UpdateStatus>('update-status', callback);
    }
    const legacy = getLegacyBridge();
    if (!legacy?.onUpdateStatus) return () => {};
    return legacy.onUpdateStatus(callback);
  },
  getNotifierEvents: async (): Promise<NotifierEvent[]> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<NotifierEvent[]>('get_notifier_events');
      } catch {
        return [];
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getNotifierEvents) return [];
    return legacy.getNotifierEvents();
  },
  markAllNotifierRead: async (): Promise<NotifierEvent[]> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<NotifierEvent[]>('mark_all_notifier_read');
      } catch {
        return [];
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.markAllNotifierRead) return [];
    return legacy.markAllNotifierRead();
  },
  onNotifierEvents: (callback: (events: NotifierEvent[]) => void): (() => void) => {
    if (isTauriRuntime()) {
      return tauriListen<NotifierEvent[]>('notifier-events', callback);
    }
    const legacy = getLegacyBridge();
    if (!legacy?.onNotifierEvents) return () => {};
    return legacy.onNotifierEvents(callback);
  },
  consumeAuthToken: async (): Promise<string | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<string | null>('consume_auth_token');
      } catch {
        return null;
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.consumeAuthToken) return null;
    return legacy.consumeAuthToken();
  },
  log: async (message: string, data?: Record<string, unknown> | null): Promise<void> => {
    if (isTauriRuntime()) {
      try {
        await tauriInvoke('log_event', { message, data: data ?? null });
      } catch {
        // Ignore logging IPC failures so UI flows are never blocked.
      }
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.log) return;
    await legacy.log({ message, data: data ?? null });
  },
  getDesktopLogStatus: async (): Promise<DesktopLogStatus | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<DesktopLogStatus>('get_log_status');
      } catch {
        return null;
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getDesktopLogStatus) return null;
    return legacy.getDesktopLogStatus();
  },
  getDesktopLogEvents: async (limit = 50): Promise<DesktopLogEvent[]> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<DesktopLogEvent[]>('get_log_events', { limit });
      } catch {
        return [];
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getDesktopLogEvents) return [];
    return legacy.getDesktopLogEvents(limit);
  },
  setDesktopLogEnabled: async (enabled: boolean): Promise<DesktopLogStatus | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<DesktopLogStatus>('set_log_enabled', { enabled });
      } catch {
        return null;
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.setDesktopLogEnabled) return null;
    return legacy.setDesktopLogEnabled(enabled);
  },
  clearDesktopLogBuffer: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('clear_log_buffer');
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.clearDesktopLogBuffer) return;
    await legacy.clearDesktopLogBuffer();
  },
  openDesktopLogFolder: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('open_log_folder');
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.openDesktopLogFolder) return;
    await legacy.openDesktopLogFolder();
  },
  getDesktopCrashStatus: async (): Promise<DesktopCrashStatus | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<DesktopCrashStatus>('get_crash_status');
      } catch {
        return null;
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getDesktopCrashStatus) return null;
    return legacy.getDesktopCrashStatus();
  },
  openDesktopCrashFolder: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('open_crash_folder');
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.openDesktopCrashFolder) return;
    await legacy.openDesktopCrashFolder();
  },
  exportSupportBundle: async (rendererBundle: unknown): Promise<SupportBundleResult | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<SupportBundleResult>('export_support_bundle', { rendererBundle });
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.exportSupportBundle) return null;
    return legacy.exportSupportBundle(rendererBundle);
  },
  showWindow: async (): Promise<void> => {
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await getWindowModule();
      await getCurrentWindow().show();
    } catch {
      // Ignore if window show is unsupported or already visible.
    }
  },
  setWindowBackgroundColor: async (hex: string): Promise<void> => {
    if (!isTauriRuntime()) return;
    try {
      const { getCurrentWindow } = await getWindowModule();
      await getCurrentWindow().setBackgroundColor(hex);
    } catch {
      // Ignore on platforms/webviews that do not support dynamic background colors.
    }
  },
  minimizeWindow: async (): Promise<void> => {
    if (isTauriRuntime()) {
      const { getCurrentWindow } = await getWindowModule();
      await getCurrentWindow().minimize();
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.minimizeWindow) return;
    await legacy.minimizeWindow();
  },
  toggleMaximize: async (): Promise<DesktopWindowState | null> => {
    if (isTauriRuntime()) {
      const { getCurrentWindow } = await getWindowModule();
      await getCurrentWindow().toggleMaximize();
      // Window state updates arrive via the `window-state` event; avoid a redundant IPC roundtrip.
      return null;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.toggleMaximize) return null;
    return legacy.toggleMaximize();
  },
  closeWindow: async (): Promise<void> => {
    if (isTauriRuntime()) {
      const { getCurrentWindow } = await getWindowModule();
      await getCurrentWindow().close();
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.closeWindow) return;
    await legacy.closeWindow();
  },
  restartApp: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('restart_app');
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.restartApp) return;
    await legacy.restartApp();
  },
  clearAniListSession: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('clear_anilist_session');
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.clearAniListSession) return;
    await legacy.clearAniListSession();
  },
  getWindowState: async (): Promise<DesktopWindowState | null> => {
    if (isTauriRuntime()) {
      try {
        const { getCurrentWindow } = await getWindowModule();
        return { isMaximized: await getCurrentWindow().isMaximized() };
      } catch {
        return null;
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getWindowState) return null;
    return legacy.getWindowState();
  },
  onWindowState: (callback: (state: DesktopWindowState) => void): (() => void) => {
    if (isTauriRuntime()) {
      return tauriListen<DesktopWindowState>('window-state', callback);
    }
    const legacy = getLegacyBridge();
    if (!legacy?.onWindowState) return () => {};
    return legacy.onWindowState(callback);
  },
  onWindowFocus: (callback: (focused: boolean) => void): (() => void) => {
    if (!isTauriRuntime()) return () => {};
    let active = true;
    let unlistenFn: (() => void) | null = null;
    void getWindowModule()
      .then(({ getCurrentWindow }) => {
        if (!active) return;
        return getCurrentWindow().onFocusChanged(({ payload }) => {
          callback(payload);
        });
      })
      .then((unlisten) => {
        if (!unlisten) return;
        if (!active) {
          unlisten();
        } else {
          unlistenFn = unlisten;
        }
      })
      .catch(() => {
        // Ignore focus listener failures outside a live Tauri webview.
      });
    return () => {
      active = false;
      unlistenFn?.();
    };
  },
  onApiStatus: (callback: (status: ApiStatusPayload) => void): (() => void) => {
    if (isTauriRuntime()) {
      return tauriListen<ApiStatusPayload>('manverse:api-status', callback);
    }
    const legacy = getLegacyBridge();
    if (!legacy?.onApiStatus) return () => {};
    return legacy.onApiStatus(callback);
  },
  onAuthCallback: (callback: (tokenOrCode: string) => void): (() => void) => {
    if (isTauriRuntime()) {
      return tauriListen<string>('manverse:auth-callback', callback);
    }
    const legacy = getLegacyBridge();
    if (!legacy?.onAuthCallback) return () => {};
    return legacy.onAuthCallback(callback);
  },
  getLanInfo: async (): Promise<LanAccessInfo> => {
    if (isTauriRuntime()) {
      return tauriInvoke<LanAccessInfo>('get_lan_info');
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getLanInfo) {
      throw new Error('Desktop bridge unavailable');
    }
    return legacy.getLanInfo();
  },
  setLanAccess: async (
    payload: { enabled: boolean; host?: string | null },
  ): Promise<LanAccessInfo> => {
    if (isTauriRuntime()) {
      return tauriInvoke<LanAccessInfo>('set_lan_access', payload);
    }
    const legacy = getLegacyBridge();
    if (!legacy?.setLanAccess) {
      throw new Error('Desktop bridge unavailable');
    }
    return legacy.setLanAccess(payload);
  },
  checkLanHealth: async (payload: { host?: string | null }): Promise<LanHealth> => {
    if (isTauriRuntime()) {
      return tauriInvoke<LanHealth>('check_lan_health', payload);
    }
    const legacy = getLegacyBridge();
    if (!legacy?.checkLanHealth) {
      throw new Error('Desktop bridge unavailable');
    }
    return legacy.checkLanHealth(payload);
  },
  getDownloadsPath: async (): Promise<string | null> => {
    if (isTauriRuntime()) {
      try {
        return await tauriInvoke<string>('get_downloads_path');
      } catch {
        return null;
      }
    }
    const legacy = getLegacyBridge();
    if (!legacy?.getDownloadsPath) return null;
    return legacy.getDownloadsPath();
  },
  openDownloadsFolder: async (): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('open_downloads_folder');
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.openDownloadsFolder) return;
    await legacy.openDownloadsFolder();
  },
  revealDownloadFile: async (relativePath: string): Promise<void> => {
    if (isTauriRuntime()) {
      await tauriInvoke('reveal_download_file', { relativePath });
      return;
    }
    const legacy = getLegacyBridge();
    if (!legacy?.revealDownloadFile) return;
    await legacy.revealDownloadFile(relativePath);
  },
  pickDownloadsFolder: async (): Promise<string | null> => {
    if (isTauriRuntime()) {
      return tauriInvoke<string | null>('pick_downloads_folder');
    }
    const legacy = getLegacyBridge();
    if (!legacy?.pickDownloadsFolder) return null;
    return legacy.pickDownloadsFolder();
  },
};
