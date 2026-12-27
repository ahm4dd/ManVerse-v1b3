import { describe, expect, it } from 'vitest';
import { deriveProviderHealth } from './provider-health';
import {
  getProviderErrorInfo,
  getProviderStatusMeta,
  getUnavailableProviderError,
} from './provider-status';
import { Providers } from './providers';

describe('getProviderErrorInfo', () => {
  it('explains missing system browser and solver options clearly', () => {
    const byCode = getProviderErrorInfo({
      status: 503,
      code: 'BROWSER_UNAVAILABLE',
      message: 'Service unavailable',
    });
    expect(byCode.label).toBe('Browser missing');
    expect(byCode.message).toMatch(/Microsoft Edge/i);
    expect(byCode.message).toMatch(/Google Chrome/i);
    expect(byCode.message).toMatch(/PUPPETEER_EXECUTABLE_PATH/);

    const byMessage = getProviderErrorInfo({
      message: 'No system Chromium/Chrome/Edge executable found',
    });
    expect(byMessage.label).toBe('Browser missing');

    const meta = getProviderStatusMeta('failed', byCode);
    expect(meta.label).toBe('Browser missing');
    expect(meta.tone).toBe('failed');
  });

  it('classifies HTTP 521 as Site down and CLOUDFLARE_CHALLENGE with explicit guidance', () => {
    const siteDown = getProviderErrorInfo({ status: 521, message: 'Origin down 521' });
    expect(siteDown.label).toBe('Site down');
    expect(siteDown.message).toMatch(/HTTP 521/);

    const cfBlocked = getProviderErrorInfo({
      status: 503,
      code: 'CLOUDFLARE_CHALLENGE',
      message: 'Challenge not cleared',
    });
    expect(cfBlocked.label).toBe('Blocked');
    expect(cfBlocked.message).toMatch(/Chrome\/Edge|FlareSolverr/i);
  });

  it('derives blocked capability status in deriveProviderHealth when browser is missing', () => {
    const health = {
      updatedAt: new Date().toISOString(),
      total: 0,
      success: 0,
      failed: 0,
      avgDurationMs: 0,
      providers: [],
      recentErrors: [],
      capabilities: {
        browserAvailable: false,
        browserName: null,
        solverMode: 'auto' as const,
        flareSolverrReachable: false,
        checkedAt: new Date().toISOString(),
        providers: [
          {
            provider: Providers.AsuraScans,
            mode: 'http' as const,
            requiresBrowser: false,
            available: true,
          },
          {
            provider: Providers.Toonily,
            mode: 'challenge' as const,
            requiresBrowser: true,
            available: false,
            reason:
              'Requires Google Chrome, Microsoft Edge, or Brave installed locally (or FlareSolverr).',
          },
        ],
      },
    };

    const asura = deriveProviderHealth(Providers.AsuraScans, health, null);
    expect(asura.status).toBe('stable');
    expect(asura.detail).toBe('Ready (HTTP).');

    const toonily = deriveProviderHealth(Providers.Toonily, health, null);
    expect(toonily.status).toBe('blocked');
    expect(toonily.detail).toMatch(/Google Chrome.*Microsoft Edge/i);

    const err = getUnavailableProviderError(health.capabilities.providers[1]);
    expect(err.label).toBe('Browser missing');
  });
});
