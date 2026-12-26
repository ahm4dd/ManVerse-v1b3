import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CUSTOM_API_URL_KEY,
  getApiUrl,
  getCustomApiUrl,
  resolveDesktopApiUrl,
  setCustomApiUrl,
  setRuntimeApiUrl,
} from './api-client';

function setLocation(url: string, extras?: { tauri?: boolean }) {
  const parsed = new URL(url);
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: parsed.origin,
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port,
      pathname: parsed.pathname,
      search: parsed.search,
      href: parsed.href,
    },
  });
  if (extras?.tauri) {
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  } else {
    delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  }
}

describe('api-client URL resolution', () => {
  beforeEach(() => {
    setRuntimeApiUrl(null);
    vi.stubGlobal('localStorage', {
      _map: new Map<string, string>(),
      getItem(k: string) {
        return this._map.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        this._map.set(k, v);
      },
      removeItem(k: string) {
        this._map.delete(k);
      },
    });
  });

  it('uses same origin on phone LAN, custom ports, and HTTPS reverse proxies', () => {
    setLocation('http://192.168.1.25:3001/');
    expect(getApiUrl()).toBe('http://192.168.1.25:3001');

    setLocation('http://192.168.1.25:8080/');
    expect(getApiUrl()).toBe('http://192.168.1.25:8080');

    setLocation('https://manverse.example.com/');
    expect(getApiUrl()).toBe('https://manverse.example.com');
  });

  it('keeps port 3001 during Vite dev server sessions', () => {
    setLocation('http://192.168.1.25:3000/');
    expect(getApiUrl()).toBe('http://192.168.1.25:3001');

    setLocation('http://localhost:5173/');
    expect(getApiUrl()).toBe('http://localhost:3001');
  });

  it('supports setting, reading, and clearing a custom API URL in browser mode', () => {
    setLocation('http://192.168.1.25:3001/');
    const saved = setCustomApiUrl('https://manga.home.arpa/');
    expect(saved).toBe('https://manga.home.arpa');
    expect(getCustomApiUrl()).toBe('https://manga.home.arpa');
    expect(localStorage.getItem(CUSTOM_API_URL_KEY)).toBe('https://manga.home.arpa');
    expect(getApiUrl()).toBe('https://manga.home.arpa');

    expect(() => setCustomApiUrl('ftp://invalid.host')).toThrow();

    setCustomApiUrl(null);
    expect(getCustomApiUrl()).toBeNull();
    expect(getApiUrl()).toBe('http://192.168.1.25:3001');
  });

  it('keeps Tauri desktop WebView requests on loopback', () => {
    setLocation('tauri://localhost/', { tauri: true });
    expect(getApiUrl()).toBe('http://127.0.0.1:3001');
    expect(resolveDesktopApiUrl('http://192.168.1.25:4321')).toBe('http://127.0.0.1:4321');
    expect(resolveDesktopApiUrl('https://manverse.example.com')).toBe('http://127.0.0.1:443');
    expect(resolveDesktopApiUrl('http://127.0.0.1:3001')).toBe('http://127.0.0.1:3001');
  });
});
